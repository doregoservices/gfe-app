-- 0031 : 1) le chef comptable et le chef du cabinet sont des comptables à part entière
--        (ils figurent dans la liste des comptables et peuvent suivre une entreprise) ;
--        2) le cabinet ne peut jamais rester sans comptable actif.

-- Comptable actif : comptable, chef comptable ou chef du cabinet, non bloqué
create or replace function gfe.est_comptable_actif(p_profil uuid) returns boolean
language sql stable security definer set search_path = gfe, public as $$
  select exists (select 1 from gfe.profils p where p.id = p_profil
                 and p.role in ('comptable','chef_comptable','chef_cabinet') and not p.bloque);
$$;

-- Garde : après l'action, il reste au moins un autre comptable actif
create or replace function gfe.reste_un_comptable_sans(p_profil uuid) returns boolean
language sql stable security definer set search_path = gfe, public as $$
  select exists (select 1 from gfe.profils p where p.id <> p_profil
                 and p.role in ('comptable','chef_comptable','chef_cabinet') and not p.bloque);
$$;

-- Liste des comptables (réattribution et rattachement) : tous les comptables actifs, chefs compris
create or replace function gfe.lister_comptables() returns table(id uuid, nom text)
language sql stable security definer set search_path = gfe, public as $$
  select p.id, p.nom from gfe.profils p
  where p.role in ('comptable','chef_comptable','chef_cabinet') and not p.bloque and gfe.est_comptable()
  order by p.nom;
$$;

-- Bloquer : refusé si ce serait le dernier comptable actif
create or replace function gfe.bloquer_compte(p_profil uuid, p_bloque boolean) returns void
language plpgsql security definer set search_path = gfe, public as $$
declare cible text;
begin
  if not gfe.est_chef() then raise exception 'Réservé aux chefs'; end if;
  select role into cible from gfe.profils where id = p_profil;
  if cible is null then raise exception 'Compte introuvable'; end if;
  if cible = 'chef_cabinet' then raise exception 'Le chef du cabinet ne peut pas être bloqué'; end if;
  if p_bloque and gfe.est_comptable_actif(p_profil) and not gfe.reste_un_comptable_sans(p_profil) then
    raise exception 'Le cabinet ne peut pas rester sans comptable actif';
  end if;
  update gfe.profils set bloque = p_bloque where id = p_profil;
end $$;

-- Retrait : refusé si ce serait le dernier comptable actif
create or replace function gfe.retirer_role(p_profil uuid) returns void
language plpgsql security definer set search_path = gfe, public as $$
declare cible text;
begin
  if not gfe.est_chef() then raise exception 'Réservé aux chefs'; end if;
  select role into cible from gfe.profils where id = p_profil;
  if cible is null then raise exception 'Compte introuvable'; end if;
  if cible = 'chef_cabinet' then raise exception 'Le chef du cabinet ne peut pas être retiré'; end if;
  if cible = 'chef_comptable' and not gfe.est_chef_cabinet() then
    raise exception 'Seul le chef du cabinet peut retirer un chef comptable';
  end if;
  if exists (select 1 from gfe.entreprises where comptable_id = p_profil) then
    raise exception 'Ce comptable suit encore des entreprises : réattribuez-les avant de le retirer';
  end if;
  if gfe.est_comptable_actif(p_profil) and not gfe.reste_un_comptable_sans(p_profil) then
    raise exception 'Le cabinet ne peut pas rester sans comptable actif';
  end if;
  delete from gfe.appartenances where profil_id = p_profil;
  update gfe.profils set role = 'retire', bloque = true where id = p_profil;
end $$;

-- Création d'entreprise et rattachement : tout comptable actif (chefs compris) peut être choisi
create or replace function gfe.chef_creer_entreprise(p_nom text, p_comptable uuid) returns uuid
language plpgsql security definer set search_path = gfe, public as $$
declare eid uuid;
begin
  if not gfe.est_chef() then raise exception 'Réservé aux chefs'; end if;
  if nullif(trim(p_nom), '') is null then raise exception 'Nom de l''entreprise obligatoire'; end if;
  if not gfe.est_comptable_actif(p_comptable) then
    raise exception 'Choisissez un comptable actif (comptable ou chef)';
  end if;
  insert into gfe.entreprises (nom, comptable_id) values (trim(p_nom), p_comptable) returning id into eid;
  return eid;
end $$;

-- Rattachement client : même logique, comptable choisi parmi tous les comptables actifs
create or replace function gfe.chef_rattacher_client(p_email text, p_entreprise uuid, p_comptable uuid, p_modules text[])
returns text
language plpgsql security definer set search_path = gfe, public, auth as $$
declare pid uuid; ancien uuid; m text;
begin
  if not gfe.est_chef() then raise exception 'Réservé aux chefs (chef comptable ou chef du cabinet)'; end if;
  select u.id into pid from auth.users u where lower(u.email) = lower(trim(p_email));
  if pid is null then raise exception 'Aucun compte pour cet e-mail. Créez-le d''abord (le client doit s''inscrire ou le chef crée le compte).'; end if;
  if exists (select 1 from gfe.profils where id = pid and role in ('comptable','chef_comptable','chef_cabinet')) then
    raise exception 'Ce compte a déjà un rôle du cabinet : il ne peut pas être client';
  end if;
  if not gfe.est_comptable_actif(p_comptable) then
    raise exception 'Choisissez un comptable actif (comptable ou chef)';
  end if;
  if not exists (select 1 from gfe.entreprises where id = p_entreprise) then
    raise exception 'Entreprise inconnue';
  end if;

  -- modules de l'entreprise (ceux cochés sont actifs, les autres désactivés)
  foreach m in array array['stock','comptabilite','rh_paie'] loop
    insert into gfe.modules_actifs (entreprise_id, module, actif)
    values (p_entreprise, m, m = any(coalesce(p_modules, array[]::text[])))
    on conflict (entreprise_id, module) do update set actif = excluded.actif;
  end loop;

  -- comptable qui suit l'entreprise ; l'ancien perd son accès à l'entreprise
  select comptable_id into ancien from gfe.entreprises where id = p_entreprise;
  update gfe.entreprises set comptable_id = p_comptable where id = p_entreprise;
  if ancien is not null and ancien <> p_comptable then
    delete from gfe.appartenances where entreprise_id = p_entreprise and profil_id = ancien;
  end if;

  -- le compte devient client actif, rattaché à l'entreprise
  update gfe.profils set role = 'entreprise', bloque = false where id = pid;
  insert into gfe.appartenances (profil_id, entreprise_id, role)
  values (pid, p_entreprise, 'utilisateur') on conflict (profil_id, entreprise_id) do nothing;

  return 'Client rattaché à l''entreprise ; modules : ' ||
         coalesce(array_to_string(p_modules, ', '), 'aucun');
end $$;
