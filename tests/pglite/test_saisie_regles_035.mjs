// Test de la migration 0035 : période ouverte, modification 15 minutes, validation client, déverrouillage comptable.
// Lancer : cd tests/pglite && node test_saisie_regles_035.mjs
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
  update gfe.modules_actifs set actif=false where entreprise_id='${E2}' and module='comptabilite';
`);
const q = async (sql, uid) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid||''}', false);`); try { return await db.query(sql); } catch (e) { return { err: e.message.split('\n')[0] }; } finally { await db.exec('reset role;'); } };
let echecs = 0;
const verifie = (nom, ok, detail) => { if (!ok) echecs++; console.log((ok ? 'OK    ' : 'ECHEC ') + nom + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };

// Saisie de départ par le client
let r = await q(`insert into gfe.saisies_client_compta (entreprise_id, date_operation, type_code, mode, libelle, montant, saisi_par)
  values ('${E}', '2026-09-10', 'AUT', 'Espèces', 'Frais', 5000, '${CLIENT}') returning id`, CLIENT);
const S = r.rows?.[0]?.id;
verifie('saisie de base', !!S, r.err);

// 1. Période ouverte : le comptable la fixe ; le client ne peut pas
r = await q(`select gfe.definir_periode_saisie('${E}', '2026-09-01', '2026-09-30')`, CLIENT);
verifie('client : définir la période refusé', r.err !== undefined, r.err);
r = await q(`select gfe.definir_periode_saisie('${E}', '2026-09-01', '2026-09-30')`, COMPT);
verifie('comptable : période ouverte définie', r.err === undefined, r.err);
r = await q(`insert into gfe.saisies_client_compta (entreprise_id, date_operation, type_code, mode, libelle, montant, saisi_par)
  values ('${E}', '2026-10-02', 'AUT', 'Espèces', 'Hors période', 100, '${CLIENT}')`, CLIENT);
verifie('date hors période refusée à la saisie', r.err !== undefined && /hors de la période/.test(r.err), r.err);

// 2. Modification pendant 15 minutes
r = await q(`select gfe.modifier_saisie_client('${S}', '2026-09-11', 'AUT', 'Espèces', 'Frais corrigés', null, 6000, null, null, null)`, CLIENT);
verifie('modification dans les 15 minutes', r.err === undefined, r.err);
r = await q(`select libelle, montant from gfe.saisies_client_compta where id='${S}'`, COMPT);
verifie('modification enregistrée', r.rows?.[0]?.libelle === 'Frais corrigés' && Number(r.rows?.[0]?.montant) === 6000, r.rows?.[0]);
r = await q(`select gfe.modifier_saisie_client('${S}', '2026-10-05', 'AUT', 'Espèces', 'x', null, 1, null, null, null)`, CLIENT);
verifie('modification hors période refusée', r.err !== undefined, r.err);
r = await q(`select gfe.modifier_saisie_client('${S}', '2026-09-11', 'AUT', 'Espèces', 'x', null, 1, null, null, null)`, AUTRE);
verifie('autre entreprise : modification refusée', r.err !== undefined, r.err);

// 3. Ligne vieille de plus de 15 minutes : figée
await db.exec(`update gfe.saisies_client_compta set saisi_le = now() - interval '20 minutes' where id='${S}'`);
r = await q(`select gfe.modifier_saisie_client('${S}', '2026-09-11', 'AUT', 'Espèces', 'Trop tard', null, 7000, null, null, null)`, CLIENT);
verifie('après 15 minutes : ligne figée', r.err !== undefined && /figée/.test(r.err), r.err);

// 4. Déverrouillage par le comptable puis modification
r = await q(`select gfe.deverrouiller_saisie_client('${S}')`, CLIENT);
verifie('client : déverrouillage refusé', r.err !== undefined, r.err);
r = await q(`select gfe.deverrouiller_saisie_client('${S}')`, COMPT);
verifie('comptable : déverrouillage', r.err === undefined, r.err);
r = await q(`select gfe.modifier_saisie_client('${S}', '2026-09-11', 'AUT', 'Espèces', 'Après déverrouillage', null, 7000, null, null, null)`, CLIENT);
verifie('modification après déverrouillage', r.err === undefined, r.err);

// 5. Validation client (OUI) : ligne figée
await db.exec(`update gfe.saisies_client_compta set saisi_le = now() where id='${S}'`);
r = await q(`select gfe.valider_ligne_client('${S}')`, CLIENT);
verifie('client : validation (OUI)', r.err === undefined, r.err);
r = await q(`select gfe.modifier_saisie_client('${S}', '2026-09-11', 'AUT', 'Espèces', 'Après OUI', null, 7000, null, null, null)`, CLIENT);
verifie('ligne validée par le client : figée', r.err !== undefined && /figée/.test(r.err), r.err);
r = await q(`select gfe.deverrouiller_saisie_client('${S}')`, COMPT);
r = await q(`select gfe.modifier_saisie_client('${S}', '2026-09-11', 'AUT', 'Espèces', 'Après OUI', null, 7000, null, null, null)`, CLIENT);
verifie('après déverrouillage du comptable : modifiable', r.err === undefined, r.err);

console.log(echecs ? `\n${echecs} ECHEC(S)` : '\nTous les contrôles sont OK');
process.exit(echecs ? 1 : 0);
