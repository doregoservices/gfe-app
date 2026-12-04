-- 0034 : tiers pour la saisie client et catégorie choisie par le comptable.
-- 1. Chaque entreprise a les tiers « FOURNISSEURS DIVERS » et « CLIENTS DIVERS » (modèle SAISIE).
-- 2. Le client peut créer ses propres tiers (nom + type Client ou Fournisseur), sans compte :
--    les numéros de compte sont ajoutés par le comptable.
-- 3. Le client ne choisit pas la catégorie (plan de comptes) : le comptable la fixe à la validation.

-- 1. Tiers divers
create or replace function gfe.creer_tiers_divers(eid uuid) returns void
language plpgsql security definer set search_path = gfe, public as $$
begin
  if not exists (select 1 from gfe.tiers where entreprise_id = eid and upper(nom) = 'FOURNISSEURS DIVERS') then
    insert into gfe.tiers (entreprise_id, code, nom, type) values (eid, 'FDIV', 'FOURNISSEURS DIVERS', 'Fournisseur');
  end if;
  if not exists (select 1 from gfe.tiers where entreprise_id = eid and upper(nom) = 'CLIENTS DIVERS') then
    insert into gfe.tiers (entreprise_id, code, nom, type) values (eid, 'CDIV', 'CLIENTS DIVERS', 'Client');
  end if;
end $$;

create or replace function gfe.trg_tiers_divers() returns trigger
language plpgsql security definer set search_path = gfe, public as $$
begin
  perform gfe.creer_tiers_divers(new.id);
  return new;
end $$;

drop trigger if exists trg_entreprise_tiers_divers on gfe.entreprises;
create trigger trg_entreprise_tiers_divers after insert on gfe.entreprises
  for each row execute function gfe.trg_tiers_divers();

do $$
declare e record;
begin
  for e in select id from gfe.entreprises loop
    perform gfe.creer_tiers_divers(e.id);
  end loop;
end $$;

-- 2. Création de tiers par le client (ou le comptable), sans compte
create or replace function gfe.creer_tiers_client(eid uuid, p_nom text, p_type text) returns uuid
language plpgsql security definer set search_path = gfe, public as $$
declare nom_propre text := trim(coalesce(p_nom, '')); tid uuid;
begin
  if not gfe.est_membre(eid) then raise exception 'Accès refusé à cette entreprise'; end if;
  if not gfe.module_actif(eid, 'comptabilite') then raise exception 'Module Comptabilité inactif'; end if;
  if length(nom_propre) = 0 then raise exception 'Indiquez le nom du tiers'; end if;
  if p_type not in ('Client','Fournisseur') then raise exception 'Type : Client ou Fournisseur'; end if;
  -- Pas de doublon : on renvoie le tiers existant
  select id into tid from gfe.tiers where entreprise_id = eid and upper(nom) = upper(nom_propre) LIMIT 1;
  if tid is not null then return tid; end if;
  insert into gfe.tiers (entreprise_id, code, nom, type)
    values (eid, 'T-' || upper(left(regexp_replace(nom_propre, '[^A-Za-z0-9]', '', 'g'), 12)) || '-' || substr(gen_random_uuid()::text, 1, 4),
            nom_propre, p_type)
    returning id into tid;
  return tid;
end $$;
grant execute on function gfe.creer_tiers_client(uuid, text, text) to authenticated;

-- 3. Validation avec catégorie choisie par le comptable
drop function if exists gfe.valider_saisie_client(uuid);
create or replace function gfe.valider_saisie_client(sid uuid, p_categorie text default null) returns uuid
language plpgsql security definer set search_path = gfe, public as $$
declare s gfe.saisies_client_compta; oid uuid; cat text;
begin
  select * into s from gfe.saisies_client_compta where id = sid;
  if not found then raise exception 'Saisie introuvable'; end if;
  if not gfe.est_comptable_de(s.entreprise_id) then raise exception 'Réservé au comptable de cette entreprise'; end if;
  if s.statut <> 'en_attente' then raise exception 'Cette saisie a déjà été traitée'; end if;
  cat := coalesce(nullif(trim(p_categorie), ''), s.categorie);
  insert into gfe.operations (entreprise_id, date_operation, type_code, mode, libelle, categorie, tiers_id, montant, piece)
    values (s.entreprise_id, s.date_operation, s.type_code, s.mode, s.libelle, cat, s.tiers_id, s.montant, s.piece)
    returning id into oid;
  update gfe.saisies_client_compta
     set statut = 'validee', categorie = cat, operation_id = oid, traite_par = auth.uid(), traite_le = now()
   where id = sid;
  return oid;
end $$;
grant execute on function gfe.valider_saisie_client(uuid, text) to authenticated;
