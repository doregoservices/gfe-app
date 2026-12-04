// Test de la migration 0034 : tiers divers, création de tiers par le client, catégorie fixée par le comptable.
// Lancer : cd tests/pglite && node test_tiers_034.mjs
import { PGlite } from '@electric-sql/pglite';
import fs from 'fs';
const dir = new URL('../../supabase/migrations', import.meta.url).pathname;
const db = new PGlite();
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin;
  create schema auth; create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
  create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
`);
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await db.exec(fs.readFileSync(`${dir}/${f}`, 'utf8'));

const COMPT = '22222222-2222-2222-2222-222222222222', CLIENT = '33333333-3333-3333-3333-333333333333', AUTRE = '44444444-4444-4444-4444-444444444444';
const E = 'aaaaaaaa-0000-0000-0000-000000000001', E2 = 'aaaaaaaa-0000-0000-0000-000000000002';
await db.exec(`
  insert into auth.users (id, email) values ('${COMPT}','compt@test.local'), ('${CLIENT}','client@test.local'), ('${AUTRE}','autre@test.local');
  update gfe.profils set role='comptable', bloque=false where id='${COMPT}';
  update gfe.profils set role='entreprise', bloque=false where id='${CLIENT}';
  update gfe.profils set role='entreprise', bloque=false where id='${AUTRE}';
  insert into gfe.entreprises (id, nom, comptable_id) values ('${E}', 'CLIENT TEST SARL', '${COMPT}');
  insert into gfe.entreprises (id, nom, comptable_id) values ('${E2}', 'AUTRE SARL', '${COMPT}');
  insert into gfe.appartenances (entreprise_id, profil_id, role) values ('${E}', '${CLIENT}', 'utilisateur');
  insert into gfe.parametres_entreprise (entreprise_id) values ('${E}') on conflict do nothing;
  update gfe.modules_actifs set actif=true where entreprise_id='${E}' and module='comptabilite';
  insert into gfe.plan_comptes (entreprise_id, numero_interne, numero_affiche, libelle) values ('${E}', '41100000', '41100000', 'CLIENTS') on conflict do nothing;
  update gfe.modules_actifs set actif=false where entreprise_id='${E2}' and module='comptabilite';
`);
const q = async (sql, uid) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid||''}', false);`); try { return await db.query(sql); } catch (e) { return { err: e.message.split('\n')[0] }; } finally { await db.exec('reset role;'); } };
let echecs = 0;
const verifie = (nom, ok, detail) => { if (!ok) echecs++; console.log((ok ? 'OK    ' : 'ECHEC ') + nom + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };

// 1. Tiers divers présents pour chaque entreprise (y compris créée après l'installation)
let r = await q(`select count(*)::int n from gfe.tiers where entreprise_id='${E}' and nom in ('FOURNISSEURS DIVERS','CLIENTS DIVERS')`, COMPT);
verifie('tiers divers créés pour une entreprise', r.rows?.[0]?.n === 2, r.rows?.[0] ?? r.err);
r = await q(`select count(*)::int n from gfe.tiers where entreprise_id='${E2}' and nom in ('FOURNISSEURS DIVERS','CLIENTS DIVERS')`, COMPT);
verifie('tiers divers créés pour une autre entreprise', r.rows?.[0]?.n === 2, r.rows?.[0] ?? r.err);
r = await q(`select gfe.creer_tiers_divers('${E}')`, COMPT);
r = await q(`select count(*)::int n from gfe.tiers where entreprise_id='${E}' and nom in ('FOURNISSEURS DIVERS','CLIENTS DIVERS')`, COMPT);
verifie('tiers divers : pas de doublon à la relance', r.rows?.[0]?.n === 2, r.rows?.[0]);

// 2. Client : création d'un tiers sans compte
r = await q(`select gfe.creer_tiers_client('${E}', 'Boutique Kouassi', 'Client') as id`, CLIENT);
verifie('client : création d\'un tiers', r.err === undefined && !!r.rows?.[0]?.id, r.err);
const T1 = r.rows?.[0]?.id;
r = await q(`select compte_tiers, compte_general, type from gfe.tiers where id='${T1}'`, COMPT);
verifie('tiers créé sans compte, type Client', r.rows?.[0]?.compte_tiers === null && r.rows?.[0]?.compte_general === null && r.rows?.[0]?.type === 'Client', r.rows?.[0]);
// 3. Doublon : même tiers renvoyé (insensible à la casse)
r = await q(`select gfe.creer_tiers_client('${E}', 'boutique kouassi', 'Fournisseur') as id`, CLIENT);
verifie('doublon : même tiers renvoyé', r.rows?.[0]?.id === T1, r.err);
// 4. Refus : nom vide, type invalide, non membre, module inactif
r = await q(`select gfe.creer_tiers_client('${E}', '  ', 'Client')`, CLIENT);
verifie('nom vide refusé', r.err !== undefined, r.err);
r = await q(`select gfe.creer_tiers_client('${E}', 'X', 'Autre')`, CLIENT);
verifie('type hors Client/Fournisseur refusé', r.err !== undefined, r.err);
r = await q(`select gfe.creer_tiers_client('${E}', 'Intrus', 'Client')`, AUTRE);
verifie('non membre refusé', r.err !== undefined, r.err);
r = await q(`select gfe.creer_tiers_client('${E2}', 'Test', 'Client')`, CLIENT);
verifie('module comptabilité inactif : refusé', r.err !== undefined, r.err);
// 5. Client : pas d'écriture directe sur les tiers
r = await q(`insert into gfe.tiers (entreprise_id, code, nom, type) values ('${E}','DIRECT','Direct','Client')`, CLIENT);
verifie('client : insertion directe de tiers refusée', r.err !== undefined, r.err);

// 6. Saisie client sans catégorie, puis validation par le comptable avec catégorie
r = await q(`insert into gfe.saisies_client_compta (entreprise_id, date_operation, type_code, mode, libelle, tiers_id, montant, statut, saisi_par)
             values ('${E}', '2026-09-10', 'VCR', null, 'Vente à crédit', '${T1}', 50000, 'en_attente', '${CLIENT}') returning id`, CLIENT);
verifie('saisie client : type VCR sans catégorie accepté à la saisie', r.err === undefined, r.err);
const S = r.rows?.[0]?.id;
r = await q(`select gfe.valider_saisie_client('${S}')`, COMPT);
verifie('validation sans catégorie refusée (catégorie obligatoire)', r.err !== undefined, r.err);
r = await q(`select gfe.valider_saisie_client('${S}', '41100000')`, CLIENT);
verifie('client : validation refusée', r.err !== undefined, r.err);
r = await q(`select gfe.valider_saisie_client('${S}', '41100000')`, COMPT);
verifie('tiers sans comptes : validation refusée tant que le comptable n\'a pas créé les comptes', r.err !== undefined, r.err);
r = await q(`update gfe.tiers set compte_tiers='41100001', compte_general='41100000' where id='${T1}'`, COMPT);
verifie('comptable : ajoute les comptes du tiers', r.err === undefined, r.err);
r = await q(`select gfe.valider_saisie_client('${S}', '41100000') as op`, COMPT);
verifie('comptable : validation avec catégorie', r.err === undefined, r.err);
r = await q(`select categorie, statut from gfe.saisies_client_compta where id='${S}'`, COMPT);
verifie('catégorie enregistrée sur la saisie validée', r.rows?.[0]?.categorie === '41100000' && r.rows?.[0]?.statut === 'validee', r.rows?.[0]);
r = await q(`select count(*)::int n from gfe.operations where entreprise_id='${E}' and categorie='41100000'`, COMPT);
verifie('opération créée avec la catégorie du comptable', r.rows?.[0]?.n === 1, r.rows?.[0]);

console.log(echecs ? `\n${echecs} ECHEC(S)` : '\nTous les contrôles sont OK');
process.exit(echecs ? 1 : 0);
