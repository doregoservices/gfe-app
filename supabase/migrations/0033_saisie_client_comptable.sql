-- 0033 : saisie comptable par le client (modèle SAISIE).
-- Le client saisit des opérations comptables (module Comptabilité actif). Elles restent
-- "en_attente" jusqu'à la validation du comptable, qui les transforme en opérations
-- (gfe.operations) et donc dans les journaux. Le client ne peut ni modifier ni valider.

create table if not exists gfe.saisies_client_compta (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references gfe.entreprises(id) on delete cascade,
  date_operation date not null,
  type_code text not null references gfe.types_operation(code),
  mode text check (mode is null or mode in ('Espèces','Banque')),
  libelle text not null check (length(trim(libelle)) > 0),
  categorie text,
  tiers_id uuid references gfe.tiers(id),
  montant numeric not null check (montant > 0),
  piece text,
  justificatif text,
  observation text,
  statut text not null default 'en_attente' check (statut in ('en_attente','validee','rejetee')),
  motif_rejet text,
  saisi_par uuid not null default auth.uid(),
  saisi_le timestamptz not null default now(),
  traite_par uuid,
  traite_le timestamptz,
  operation_id uuid references gfe.operations(id) on delete set null
);

alter table gfe.saisies_client_compta enable row level security;

drop policy if exists "saisie client voit membre" on gfe.saisies_client_compta;
create policy "saisie client voit membre" on gfe.saisies_client_compta for select to authenticated
  using (gfe.est_membre(entreprise_id));

-- Insertion : membre de l'entreprise, module Comptabilité actif, en attente, au nom de l'utilisateur
drop policy if exists "saisie client ajoute membre" on gfe.saisies_client_compta;
create policy "saisie client ajoute membre" on gfe.saisies_client_compta for insert to authenticated
  with check (gfe.est_membre(entreprise_id) and gfe.module_actif(entreprise_id, 'comptabilite')
              and statut = 'en_attente' and saisi_par = auth.uid());

-- Pas de update ni delete directs : seules les fonctions ci-dessous changent le statut.
grant select, insert on gfe.saisies_client_compta to authenticated;
revoke update, delete on gfe.saisies_client_compta from authenticated;

-- Validation par le comptable : crée l'opération dans le journal
create or replace function gfe.valider_saisie_client(sid uuid) returns uuid
language plpgsql security definer set search_path = gfe, public as $$
declare s gfe.saisies_client_compta; oid uuid;
begin
  select * into s from gfe.saisies_client_compta where id = sid;
  if not found then raise exception 'Saisie introuvable'; end if;
  if not gfe.est_comptable_de(s.entreprise_id) then raise exception 'Réservé au comptable de cette entreprise'; end if;
  if s.statut <> 'en_attente' then raise exception 'Cette saisie a déjà été traitée'; end if;
  insert into gfe.operations (entreprise_id, date_operation, type_code, mode, libelle, categorie, tiers_id, montant, piece)
    values (s.entreprise_id, s.date_operation, s.type_code, s.mode, s.libelle, s.categorie, s.tiers_id, s.montant, s.piece)
    returning id into oid;
  update gfe.saisies_client_compta
     set statut = 'validee', operation_id = oid, traite_par = auth.uid(), traite_le = now()
   where id = sid;
  return oid;
end $$;
grant execute on function gfe.valider_saisie_client(uuid) to authenticated;

-- Rejet par le comptable : motif obligatoire
create or replace function gfe.rejeter_saisie_client(sid uuid, motif text) returns void
language plpgsql security definer set search_path = gfe, public as $$
declare s gfe.saisies_client_compta;
begin
  if motif is null or length(trim(motif)) = 0 then raise exception 'Indiquez le motif du rejet'; end if;
  select * into s from gfe.saisies_client_compta where id = sid;
  if not found then raise exception 'Saisie introuvable'; end if;
  if not gfe.est_comptable_de(s.entreprise_id) then raise exception 'Réservé au comptable de cette entreprise'; end if;
  if s.statut <> 'en_attente' then raise exception 'Cette saisie a déjà été traitée'; end if;
  update gfe.saisies_client_compta
     set statut = 'rejetee', motif_rejet = trim(motif), traite_par = auth.uid(), traite_le = now()
   where id = sid;
end $$;
grant execute on function gfe.rejeter_saisie_client(uuid, text) to authenticated;
