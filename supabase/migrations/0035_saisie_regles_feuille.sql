-- 0035 : règles de la feuille SAISIE (modèle Excel) dans l'application.
--  - période ouverte (saisie_debut / saisie_fin) définie par le comptable ; date hors période refusée ;
--  - le client peut modifier sa ligne pendant 15 minutes après la saisie ;
--  - le client « valide » (OUI) : la ligne est figée ;
--  - le comptable déverrouille (OUI) une ligne figée ou hors délai ; la modification la remet à l'état en attente.

alter table gfe.saisies_client_compta
  add column if not exists valide_client boolean not null default false,
  add column if not exists deverrouille boolean not null default false,
  add column if not exists modifie_le timestamptz;

alter table gfe.parametres_entreprise
  add column if not exists saisie_debut date,
  add column if not exists saisie_fin date;

-- Contrôle de la période ouverte
create or replace function gfe.verifier_periode_saisie(eid uuid, d date) returns void
language plpgsql stable security definer set search_path = gfe, public as $$
declare debut date; fin date;
begin
  select p.saisie_debut, p.saisie_fin into debut, fin from gfe.parametres_entreprise p where p.entreprise_id = eid;
  if (debut is not null and d < debut) or (fin is not null and d > fin) then
    raise exception 'Date hors de la période ouverte (du % au %)', coalesce(to_char(debut,'DD/MM/YYYY'),'—'), coalesce(to_char(fin,'DD/MM/YYYY'),'—');
  end if;
end $$;

create or replace function gfe.trg_periode_saisie() returns trigger
language plpgsql security definer set search_path = gfe, public as $$
begin
  perform gfe.verifier_periode_saisie(new.entreprise_id, new.date_operation);
  return new;
end $$;

drop trigger if exists trg_periode_saisie on gfe.saisies_client_compta;
create trigger trg_periode_saisie before insert on gfe.saisies_client_compta
  for each row execute function gfe.trg_periode_saisie();

-- Période ouverte : comptable seulement
create or replace function gfe.definir_periode_saisie(eid uuid, debut date, fin date) returns void
language plpgsql security definer set search_path = gfe, public as $$
begin
  if not gfe.est_comptable_de(eid) then raise exception 'Réservé au comptable de cette entreprise'; end if;
  if debut is not null and fin is not null and debut > fin then raise exception 'La date de début est après la date de fin'; end if;
  insert into gfe.parametres_entreprise (entreprise_id, saisie_debut, saisie_fin) values (eid, debut, fin)
    on conflict (entreprise_id) do update set saisie_debut = excluded.saisie_debut, saisie_fin = excluded.saisie_fin;
end $$;
grant execute on function gfe.definir_periode_saisie(uuid, date, date) to authenticated;

-- Modification par le client : 15 minutes, ligne non figée (sauf déverrouillage du comptable)
create or replace function gfe.modifier_saisie_client(sid uuid, p_date date, p_type text, p_mode text, p_libelle text,
  p_tiers uuid, p_montant numeric, p_piece text, p_justificatif text, p_observation text) returns void
language plpgsql security definer set search_path = gfe, public as $$
declare s gfe.saisies_client_compta;
begin
  select * into s from gfe.saisies_client_compta where id = sid;
  if not found then raise exception 'Saisie introuvable'; end if;
  if not gfe.est_membre(s.entreprise_id) then raise exception 'Accès refusé à cette entreprise'; end if;
  if not gfe.module_actif(s.entreprise_id, 'comptabilite') then raise exception 'Module Comptabilité inactif'; end if;
  if s.statut <> 'en_attente' then raise exception 'Cette saisie a déjà été traitée par le comptable'; end if;
  if not s.deverrouille and (s.valide_client or now() > s.saisi_le + interval '15 minutes') then
    raise exception 'Ligne figée : demandez au comptable de la déverrouiller';
  end if;
  perform gfe.verifier_periode_saisie(s.entreprise_id, p_date);
  update gfe.saisies_client_compta
     set date_operation = p_date, type_code = p_type, mode = p_mode, libelle = p_libelle, tiers_id = p_tiers,
         montant = p_montant, piece = p_piece, justificatif = p_justificatif, observation = p_observation,
         deverrouille = false, valide_client = false, modifie_le = now()
   where id = sid;
end $$;
grant execute on function gfe.modifier_saisie_client(uuid, date, text, text, text, uuid, numeric, text, text, text) to authenticated;

-- « Valider » (OUI) côté client : la ligne est figée
create or replace function gfe.valider_ligne_client(sid uuid) returns void
language plpgsql security definer set search_path = gfe, public as $$
declare s gfe.saisies_client_compta;
begin
  select * into s from gfe.saisies_client_compta where id = sid;
  if not found then raise exception 'Saisie introuvable'; end if;
  if not gfe.est_membre(s.entreprise_id) then raise exception 'Accès refusé à cette entreprise'; end if;
  if s.statut <> 'en_attente' then raise exception 'Cette saisie a déjà été traitée par le comptable'; end if;
  update gfe.saisies_client_compta set valide_client = true, deverrouille = false where id = sid;
end $$;
grant execute on function gfe.valider_ligne_client(uuid) to authenticated;

-- Déverrouillage par le comptable (colonne H « OUI »)
create or replace function gfe.deverrouiller_saisie_client(sid uuid) returns void
language plpgsql security definer set search_path = gfe, public as $$
declare s gfe.saisies_client_compta;
begin
  select * into s from gfe.saisies_client_compta where id = sid;
  if not found then raise exception 'Saisie introuvable'; end if;
  if not gfe.est_comptable_de(s.entreprise_id) then raise exception 'Réservé au comptable de cette entreprise'; end if;
  if s.statut <> 'en_attente' then raise exception 'Cette saisie a déjà été traitée'; end if;
  update gfe.saisies_client_compta set deverrouille = true, valide_client = false where id = sid;
end $$;
grant execute on function gfe.deverrouiller_saisie_client(uuid) to authenticated;
