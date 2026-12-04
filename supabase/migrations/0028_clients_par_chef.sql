-- 0028 : les comptes clients sont créés et rattachés par le chef comptable (ou le chef du cabinet).
--  - Un compte qui s'inscrit seul est bloqué (en attente) : il n'accède à rien tant qu'un chef ne l'a pas rattaché.
--  - Le chef choisit en une fois : l'entreprise, le comptable qui la suit, les modules (stock, comptabilité, paie et RH).
--  - Le comptable ne crée plus de client.
-- Idempotente.

-- 1. Nouveaux comptes : en attente (bloqués) jusqu'au rattachement par un chef
create or replace function gfe.creer_profil()
returns trigger language plpgsql security definer set search_path = gfe, public as $$
begin
  insert into gfe.profils (id, nom, role, bloque)
  values (new.id, coalesce(new.raw_user_meta_data->>'nom', new.email), 'entreprise', true)
  on conflict (id) do nothing;
  return new;
end $$;

-- 2. Attribution d'un rôle du cabinet : débloque le compte (un compte en attente devient actif)
create or replace function gfe.definir_role(p_email text, p_role text) returns text
language plpgsql security definer set search_path = gfe, public, auth as $$
declare pid uuid; actuel text;
begin
  if p_role not in ('chef_comptable','comptable') then
    raise exception 'Rôle inconnu : %', p_role;
  end if;
  if p_role = 'chef_comptable' and not gfe.est_chef_cabinet() then
    raise exception 'Seul le chef du cabinet peut créer un chef comptable';
  end if;
  if not gfe.est_chef() then
    raise exception 'Réservé aux chefs (chef comptable ou chef du cabinet)';
  end if;
  select u.id into pid from auth.users u where lower(u.email) = lower(trim(p_email));
  if pid is null then raise exception 'Aucun compte pour cet e-mail. Créez-le d''abord.'; end if;
  select role into actuel from gfe.profils where id = pid;
  if actuel = 'chef_cabinet' then raise exception 'Ce compte est le chef du cabinet : rôle non modifiable'; end if;
  if actuel = 'chef_comptable' and not gfe.est_chef_cabinet() then
    raise exception 'Seul le chef du cabinet peut modifier un chef comptable';
  end if;
  if actuel is null then
    insert into gfe.profils (id, nom, role, bloque) values (pid, trim(p_email), p_role, false);
  else
    update gfe.profils set role = p_role, bloque = false where id = pid;
  end if;
  return 'Rôle « ' || p_role || ' » attribué à ' || trim(p_email);
end $$;

-- 3. Liste des clients (chef uniquement)
create or replace function gfe.lister_clients_cabinet()
returns table(id uuid, email text, bloque boolean, entreprises text)
language plpgsql stable security definer set search_path = gfe, public, auth as $$
begin
  if not gfe.est_chef() then raise exception 'Réservé aux chefs'; end if;
  return query
    select p.id, u.email::text, p.bloque,
           coalesce((select string_agg(e.nom, ', ' order by e.nom)
                       from gfe.appartenances a join gfe.entreprises e on e.id = a.entreprise_id
                      where a.profil_id = p.id), '')::text
    from gfe.profils p join auth.users u on u.id = p.id
    where p.role = 'entreprise'
    order by u.email;
end $$;

-- 4. Créer une entreprise (chef uniquement), rattachée au comptable choisi
create or replace function gfe.chef_creer_entreprise(p_nom text, p_comptable uuid) returns uuid
language plpgsql security definer set search_path = gfe, public as $$
declare eid uuid;
begin
  if not gfe.est_chef() then raise exception 'Réservé aux chefs'; end if;
  if nullif(trim(p_nom), '') is null then raise exception 'Nom de l''entreprise obligatoire'; end if;
  if not exists (select 1 from gfe.profils where id = p_comptable and role = 'comptable') then
    raise exception 'Le comptable choisi est invalide';
  end if;
  insert into gfe.entreprises (nom, comptable_id) values (trim(p_nom), p_comptable) returning id into eid;
  return eid;
end $$;

-- 5. Rattacher un client : entreprise, comptable, modules, en une seule opération (chef uniquement)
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
  if not exists (select 1 from gfe.profils where id = p_comptable and role = 'comptable') then
    raise exception 'Le comptable choisi est invalide';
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

-- 6. Droits
revoke all on function gfe.lister_clients_cabinet() from public, anon;
revoke all on function gfe.chef_creer_entreprise(text, uuid) from public, anon;
revoke all on function gfe.chef_rattacher_client(text, uuid, uuid, text[]) from public, anon;
grant execute on function gfe.lister_clients_cabinet() to authenticated;
grant execute on function gfe.chef_creer_entreprise(text, uuid) to authenticated;
grant execute on function gfe.chef_rattacher_client(text, uuid, uuid, text[]) to authenticated;
