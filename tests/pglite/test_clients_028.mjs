// Test de la migration 0028 (clients créés et rattachés par le chef) sur PGlite, schéma auth simulé.
// Lancer : cd tests/pglite && npm install && node test_clients_028.mjs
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

const CHEF = '11111111-1111-1111-1111-111111111111', COMPT = '22222222-2222-2222-2222-222222222222';
const CLIENT = '33333333-3333-3333-3333-333333333333', E = 'aaaaaaaa-0000-0000-0000-000000000001', COMPT2 = '44444444-4444-4444-4444-444444444444';
await db.exec(`
  insert into auth.users (id, email) values ('${CHEF}','chef@test.local'), ('${COMPT}','compt@test.local'), ('${COMPT2}','compt2@test.local');
  update gfe.profils set role='chef_cabinet', bloque=false where id='${CHEF}';
  update gfe.profils set role='comptable', bloque=false where id in ('${COMPT}','${COMPT2}');
  insert into gfe.entreprises (id, nom, comptable_id) values ('${E}', 'CLIENT TEST SARL', '${COMPT}');
`);
const q = async (sql, uid) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid||''}', false);`); try { return await db.query(sql); } catch (e) { return { err: e.message.split('\n')[0] }; } finally { await db.exec('reset role'); } };
let echecs = 0;
const verifie = (nom, ok, detail) => { if (!ok) echecs++; console.log((ok ? 'OK    ' : 'ECHEC ') + nom + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };

// 1. Inscription libre (le client s'inscrit seul)
await db.exec(`insert into auth.users (id, email) values ('${CLIENT}', 'client@test.local');`);
let r = await db.query(`select role, bloque from gfe.profils where id='${CLIENT}'`);
verifie('inscription libre : compte créé en attente (bloqué)', r.rows[0].role === 'entreprise' && r.rows[0].bloque === true, r.rows[0]);
r = await q(`select count(*)::int n from gfe.v_ecritures_paie`, CLIENT);
verifie('compte en attente : aucun accès aux données (paie)', r.rows && r.rows[0].n === 0 || r.err !== undefined, r.rows ?? r.err);

// 2. Un comptable ne peut pas rattacher un client
r = await q(`select gfe.chef_rattacher_client('client@test.local', '${E}', '${COMPT}', array['stock'])`, COMPT);
verifie('comptable : rattachement refusé', r.err !== undefined && /chef/i.test(r.err), r.err ?? r.rows);
r = await q(`select gfe.lister_clients_cabinet()`, COMPT);
verifie('comptable : liste des clients refusée', r.err !== undefined, r.err ?? 'accès accordé');

// 3. Le chef rattache : entreprise, comptable, modules
r = await q(`select gfe.chef_rattacher_client('client@test.local', '${E}', '${COMPT2}', array['stock','rh_paie'])`, CHEF);
verifie('chef : rattachement accepté', r.err === undefined, r.err ?? r.rows);
r = await db.query(`select p.role, p.bloque from gfe.profils p where id='${CLIENT}'`);
verifie('client : actif après rattachement', r.rows[0].role === 'entreprise' && r.rows[0].bloque === false, r.rows[0]);
r = await db.query(`select module, actif from gfe.modules_actifs where entreprise_id='${E}' order by module`);
const mods = Object.fromEntries(r.rows.map(x => [x.module, x.actif]));
verifie('modules : stock et paie cochés, comptabilité décochée', mods.stock === true && mods.rh_paie === true && mods.comptabilite === false, mods);
r = await db.query(`select comptable_id from gfe.entreprises where id='${E}'`);
verifie('entreprise rattachée au comptable choisi', r.rows[0].comptable_id === COMPT2, r.rows[0]);
r = await db.query(`select count(*)::int n from gfe.appartenances where profil_id='${CLIENT}' and entreprise_id='${E}'`);
verifie('client rattaché à l\'entreprise', r.rows[0].n === 1, r.rows[0]);
r = await q(`select count(*)::int n from gfe.appartenances where entreprise_id='${E}' and profil_id='${COMPT}'`, COMPT);
verifie('ancien comptable : plus de rattachement à l\'entreprise', r.rows[0].n === 0, r.rows[0]);

// 4. Le client voit son entreprise, le nouveau comptable la voit
r = await q(`select nom from gfe.entreprises`, CLIENT);
verifie('client : voit son entreprise', r.rows && r.rows.length === 1, r.rows ?? r.err);
r = await q(`select nom from gfe.entreprises`, COMPT2);
verifie('nouveau comptable : voit l\'entreprise', r.rows && r.rows.length === 1, r.rows ?? r.err);

// 5. Liste des clients et création d'entreprise par le chef
r = await q(`select email, bloque, entreprises from gfe.lister_clients_cabinet()`, CHEF);
verifie('chef : liste des clients', r.rows && r.rows.some(x => x.email === 'client@test.local'), r.rows ?? r.err);
r = await q(`select gfe.chef_creer_entreprise('NOUVELLE SA', '${COMPT2}') id`, CHEF);
verifie('chef : création d\'entreprise rattachée au comptable', r.rows && r.rows[0].id, r.rows ?? r.err);

// 6. Définir un rôle débloque un compte en attente
await db.exec(`insert into auth.users (id, email) values ('55555555-5555-5555-5555-555555555555','nouveau@test.local');`);
r = await q(`select gfe.definir_role('nouveau@test.local', 'comptable')`, CHEF);
r = await db.query(`select role, bloque from gfe.profils where id='55555555-5555-5555-5555-555555555555'`);
verifie('chef : attribuer un rôle débloque le compte', r.rows[0].role === 'comptable' && r.rows[0].bloque === false, r.rows[0]);

console.log(echecs === 0 ? '\nTOUS LES TESTS RÉUSSIS' : `\n${echecs} ÉCHEC(S)`);
process.exit(echecs ? 1 : 0);
