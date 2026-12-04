-- 0027 : paramètres de paie et RH modifiables (chefs), comptes de paie paramétrables,
-- base de jours du prorata paramétrable, historique de chaque modification.
-- Idempotente.

-- 1. Historique des modifications de paramètres (global : pas d'entreprise)
create table if not exists gfe.parametres_historique (
  id bigserial primary key,
  nom_table text not null,
  cle text not null,
  avant text,
  apres text,
  utilisateur uuid,
  utilisateur_email text,
  date_action timestamptz not null default now()
);
alter table gfe.parametres_historique enable row level security;
drop policy if exists "historique lu par chef" on gfe.parametres_historique;
create policy "historique lu par chef" on gfe.parametres_historique for select to authenticated
  using (gfe.est_chef());
-- Aucune politique d'écriture : seul le déclencheur écrit.

create or replace function gfe.trace_parametre() returns trigger
language plpgsql security definer set search_path = gfe, public, auth as $$
declare
  cle_ph text; av text; ap text;
begin
  if tg_op = 'DELETE' then
    cle_ph := coalesce(to_jsonb(old)->>'cle', to_jsonb(old)->>'compte_cle', to_jsonb(old)->>'ordre', '?');
    av := to_jsonb(old)::text; ap := null;
  elsif tg_op = 'INSERT' then
    cle_ph := coalesce(to_jsonb(new)->>'cle', to_jsonb(new)->>'compte_cle', to_jsonb(new)->>'ordre', '?');
    av := null; ap := to_jsonb(new)::text;
  else
    cle_ph := coalesce(to_jsonb(new)->>'cle', to_jsonb(new)->>'compte_cle', to_jsonb(new)->>'ordre', '?');
    av := to_jsonb(old)::text; ap := to_jsonb(new)::text;
  end if;
  insert into gfe.parametres_historique (nom_table, cle, avant, apres, utilisateur, utilisateur_email)
  values (tg_table_name, cle_ph, av, ap, auth.uid(),
          (select u.email from auth.users u where u.id = auth.uid()));
  return coalesce(new, old);
end $$;

-- 2. Droits : lecture pour tous les membres authentifiés (déjà en place), modification réservée aux chefs
grant insert, update, delete on gfe.rh_reglages to authenticated;
grant insert, update, delete on gfe.rh_bareme_its to authenticated;
grant insert, update, delete on gfe.rh_categories to authenticated;
grant insert, update, delete on gfe.rh_bareme_preavis to authenticated;

drop policy if exists "reglages modifiables chef" on gfe.rh_reglages;
create policy "reglages modifiables chef" on gfe.rh_reglages for all to authenticated
  using (gfe.est_chef()) with check (gfe.est_chef());
drop policy if exists "bareme its modifiable chef" on gfe.rh_bareme_its;
create policy "bareme its modifiable chef" on gfe.rh_bareme_its for all to authenticated
  using (gfe.est_chef()) with check (gfe.est_chef());
drop policy if exists "categories modifiables chef" on gfe.rh_categories;
create policy "categories modifiables chef" on gfe.rh_categories for all to authenticated
  using (gfe.est_chef()) with check (gfe.est_chef());
drop policy if exists "bareme preavis modifiable chef" on gfe.rh_bareme_preavis;
create policy "bareme preavis modifiable chef" on gfe.rh_bareme_preavis for all to authenticated
  using (gfe.est_chef()) with check (gfe.est_chef());

drop trigger if exists trace_rh_reglages on gfe.rh_reglages;
create trigger trace_rh_reglages after insert or update or delete on gfe.rh_reglages
  for each row execute function gfe.trace_parametre();
drop trigger if exists trace_rh_bareme_its on gfe.rh_bareme_its;
create trigger trace_rh_bareme_its after insert or update or delete on gfe.rh_bareme_its
  for each row execute function gfe.trace_parametre();
drop trigger if exists trace_rh_categories on gfe.rh_categories;
create trigger trace_rh_categories after insert or update or delete on gfe.rh_categories
  for each row execute function gfe.trace_parametre();
drop trigger if exists trace_rh_bareme_preavis on gfe.rh_bareme_preavis;
create trigger trace_rh_bareme_preavis after insert or update or delete on gfe.rh_bareme_preavis
  for each row execute function gfe.trace_parametre();

-- 3. Comptes de paie paramétrables (remplacent les comptes écrits dans la vue)
create table if not exists gfe.paie_comptes (
  cle text primary key,
  compte text not null check (compte ~ '^[0-9]{6,8}$'),
  libelle text not null,
  sens text not null check (sens in ('D','C'))
);
alter table gfe.paie_comptes enable row level security;
drop policy if exists "paie comptes lisibles" on gfe.paie_comptes;
create policy "paie comptes lisibles" on gfe.paie_comptes for select to authenticated using (true);
drop policy if exists "paie comptes modifiables chef" on gfe.paie_comptes;
create policy "paie comptes modifiables chef" on gfe.paie_comptes for all to authenticated
  using (gfe.est_chef()) with check (gfe.est_chef());
grant select, insert, update, delete on gfe.paie_comptes to authenticated;
drop trigger if exists trace_paie_comptes on gfe.paie_comptes;
create trigger trace_paie_comptes after insert or update or delete on gfe.paie_comptes
  for each row execute function gfe.trace_parametre();

insert into gfe.paie_comptes (cle, compte, libelle, sens) values
  ('salaires',            '66100000', 'Salaires et appointements (brut)',            'D'),
  ('transport',           '66340000', 'Indemnités de transport',                     'D'),
  ('charges_sociales',    '66410000', 'Charges sociales patronales (CNPS, AT, PF, CMU)', 'D'),
  ('its_employeur',       '64130000', 'ITS employeur',                               'D'),
  ('fdfp',                '64140000', 'FDFP',                                        'D'),
  ('personnel_net',       '42200000', 'Personnel : net à payer',                     'C'),
  ('cnps_a_payer',        '43100000', 'Organismes sociaux à payer (CNPS, CMU)',      'C'),
  ('its_a_payer',         '44700000', 'État : ITS et FDFP à payer',                  'C')
on conflict (cle) do nothing;

-- 4. Base de jours du prorata (30 par défaut, paramétrable)
insert into gfe.rh_reglages (cle, valeur, libelle, source) values
  ('base_jours_mois', 30, 'Base de jours d''un mois pour le prorata (entrée/sortie en cours de mois)', 'Choix du responsable (0026)')
on conflict (cle) do nothing;

-- 5. Vue des écritures de paie : comptes lus dans gfe.paie_comptes
create or replace view gfe.v_ecritures_paie with (security_invoker = true) as
select b.entreprise_id, 'PA'::text as journal, b.id as operation_id, n.ecr, b.date_paie as date_operation,
       'PAIE-' || to_char(b.periode, 'YYYYMM') || '-' || left(b.salarie_id::text, 8) as piece,
       'Paie ' || s.nom || ' ' || to_char(b.periode, 'MM/YYYY') as libelle,
       n.cote, n.compte, n.compte_tiers, n.tiers,
       case when n.cote = 'D' then n.montant else 0 end as debit,
       case when n.cote = 'C' then n.montant else 0 end as credit,
       b.created_at
from gfe.bulletins_paie b
join gfe.salaries s on s.id = b.salarie_id
cross join lateral (values
  (1, 'D', (select compte from gfe.paie_comptes where cle = 'salaires'), b.brut, '', ''),
  (2, 'D', (select compte from gfe.paie_comptes where cle = 'transport'), b.transport, '', ''),
  (3, 'D', (select compte from gfe.paie_comptes where cle = 'charges_sociales'), b.cnps_patronale + b.prestations_familiales + b.accidents_travail + b.maternite + b.cmu_patronale, '', ''),
  (4, 'D', (select compte from gfe.paie_comptes where cle = 'its_employeur'), b.its_patronal, '', ''),
  (5, 'D', (select compte from gfe.paie_comptes where cle = 'fdfp'), b.fdfp, '', ''),
  (6, 'C', (select compte from gfe.paie_comptes where cle = 'personnel_net'), b.net_a_payer, 'SAL-' || left(b.salarie_id::text, 8), s.nom),
  (7, 'C', (select compte from gfe.paie_comptes where cle = 'cnps_a_payer'), b.cnps_salarie + b.cmu_salarie + b.cnps_patronale + b.prestations_familiales + b.accidents_travail + b.maternite + b.cmu_patronale, '', ''),
  (8, 'C', (select compte from gfe.paie_comptes where cle = 'its_a_payer'), b.its_net + b.its_patronal, '', ''),
  (9, 'C', (select compte from gfe.paie_comptes where cle = 'its_a_payer'), b.fdfp, '', '')
) as n(ecr, cote, compte, montant, compte_tiers, tiers)
where n.montant <> 0;

-- 6. Génération des bulletins : base de jours lue dans les paramètres (0026 avec 30 en dur)
create or replace function gfe.generer_bulletins_entreprise(p_entreprise uuid, p_mois date)
returns integer
language plpgsql security definer set search_path = gfe, public as $$
declare
  s record; bl record; n integer := 0;
  debut date := date_trunc('month', p_mois)::date;
  fin date := (date_trunc('month', p_mois) + interval '1 month - 1 day')::date;
  d_debut date; d_fin date; jours numeric; f numeric; base numeric;
  brut_p numeric; transport_p numeric;
begin
  select valeur into base from gfe.rh_reglages where cle = 'base_jours_mois';
  base := coalesce(base, 30);
  for s in
    select * from gfe.salaries
    where entreprise_id = p_entreprise and mode_paie = 'mois'
      and date_entree <= fin and (date_sortie is null or date_sortie >= debut)
  loop
    d_debut := greatest(debut, s.date_entree);
    d_fin := least(fin, coalesce(s.date_sortie, fin));
    if d_debut = debut and d_fin = fin then
      jours := base;
    else
      jours := least(base, (d_fin - d_debut + 1));
    end if;
    f := jours / base;
    brut_p := round(s.salaire_base * f, 0);
    transport_p := round(s.transport * f, 0);

    select * into bl from gfe.bulletin_paie(brut_p, transport_p, s.personnes_cmu, s.parts);
    insert into gfe.bulletins_paie as bp (
      entreprise_id, salarie_id, periode, date_paie, brut, transport, cnps_salarie, cmu_salarie,
      its_brut, ricf, its_net, net_a_payer, cnps_patronale, prestations_familiales, accidents_travail,
      maternite, cmu_patronale, its_patronal, fdfp, cout_employeur)
    values (p_entreprise, s.id, fin, fin, bl.brut, bl.transport, bl.cnps_salarie, bl.cmu_salarie,
      bl.its_brut, bl.ricf, bl.its_net, bl.net_a_payer, bl.cnps_patronale, bl.prestations_familiales,
      bl.accidents_travail, bl.maternite, bl.cmu_patronale, bl.its_patronal, bl.fdfp, bl.cout_employeur)
    on conflict (salarie_id, periode) do update set
      brut = excluded.brut, transport = excluded.transport, cnps_salarie = excluded.cnps_salarie,
      cmu_salarie = excluded.cmu_salarie, its_brut = excluded.its_brut, ricf = excluded.ricf,
      its_net = excluded.its_net, net_a_payer = excluded.net_a_payer, cnps_patronale = excluded.cnps_patronale,
      prestations_familiales = excluded.prestations_familiales, accidents_travail = excluded.accidents_travail,
      maternite = excluded.maternite, cmu_patronale = excluded.cmu_patronale, its_patronal = excluded.its_patronal,
      fdfp = excluded.fdfp, cout_employeur = excluded.cout_employeur;
    n := n + 1;
  end loop;
  return n;
end $$;

-- 7. Chef : rôle courant (pour afficher l'écran de paramètres)
grant execute on function gfe.est_chef() to authenticated;
