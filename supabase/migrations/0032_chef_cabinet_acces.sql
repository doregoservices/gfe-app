-- 0032 : accès du chef du cabinet et modules par entreprise.
-- 1) Le chef du cabinet modifie son profil (nom).
-- 2) Tout chef définit les modules d'une entreprise.
-- 3) Le chef du cabinet transmet son rôle à un chef comptable ; il garde son accès de comptable.

-- 1. Profil du chef du cabinet
create or replace function gfe.chef_modifier_profil(p_nom text) returns void
language plpgsql security definer set search_path = gfe, public as $$
begin
  if not gfe.est_chef_cabinet() then raise exception 'Réservé au chef du cabinet'; end if;
  if nullif(trim(p_nom), '') is null then raise exception 'Le nom est obligatoire'; end if;
  update gfe.profils set nom = trim(p_nom) where id = auth.uid();
end $$;

-- 2. Modules d'une entreprise (chefs)
create or replace function gfe.chef_definir_modules(p_entreprise uuid, p_modules text[]) returns void
language plpgsql security definer set search_path = gfe, public as $$
declare m text;
begin
  if not gfe.est_chef() then raise exception 'Réservé aux chefs'; end if;
  if not exists (select 1 from gfe.entreprises where id = p_entreprise) then raise exception 'Entreprise inconnue'; end if;
  foreach m in array array['stock','comptabilite','rh_paie'] loop
    insert into gfe.modules_actifs (entreprise_id, module, actif)
    values (p_entreprise, m, m = any(coalesce(p_modules, array[]::text[])))
    on conflict (entreprise_id, module) do update set actif = excluded.actif;
  end loop;
end $$;

-- 3. Transmission du rôle de chef du cabinet à un chef comptable actif
create or replace function gfe.transmettre_chef_cabinet(p_email text) returns text
language plpgsql security definer set search_path = gfe, public, auth as $$
declare moi uuid := auth.uid(); cible uuid;
begin
  if not gfe.est_chef_cabinet() then raise exception 'Réservé au chef du cabinet'; end if;
  select u.id into cible from auth.users u where lower(u.email) = lower(trim(p_email));
  if cible is null then raise exception 'Aucun compte pour cet e-mail'; end if;
  if cible = moi then raise exception 'Vous êtes déjà chef du cabinet'; end if;
  if not exists (select 1 from gfe.profils where id = cible and role = 'chef_comptable' and not bloque) then
    raise exception 'Le nouveau chef du cabinet doit être un chef comptable actif';
  end if;
  update gfe.profils set role = 'chef_comptable' where id = moi;
  update gfe.profils set role = 'chef_cabinet' where id = cible;
  return 'Rôle de chef du cabinet transmis à ' || trim(p_email);
end $$;

revoke all on function gfe.chef_modifier_profil(text) from public, anon;
revoke all on function gfe.chef_definir_modules(uuid, text[]) from public, anon;
revoke all on function gfe.transmettre_chef_cabinet(text) from public, anon;
grant execute on function gfe.chef_modifier_profil(text) to authenticated;
grant execute on function gfe.chef_definir_modules(uuid, text[]) to authenticated;
grant execute on function gfe.transmettre_chef_cabinet(text) to authenticated;
