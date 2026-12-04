// Test de la migration 0030 : le chef comptable a les droits du chef du cabinet,
// sauf nommer ou retirer un chef. Lancer : cd tests/pglite && node test_droits_chef_030.mjs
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

const CABINET = '11111111-1111-1111-1111-111111111111', CHEFC = '66666666-6666-6666-6666-666666666666';
const CHEFC2 = '77777777-7777-7777-7777-777777777777', COMPT = '22222222-2222-2222-2222-222222222222';
const CLIENT = '33333333-3333-3333-3333-333333333333', COMPT3 = '88888888-8888-8888-8888-888888888888', E = 'aaaaaaaa-0000-0000-0000-000000000001';
await db.exec(`
  insert into auth.users (id, email) values ('${CABINET}','cabinet@test.local'), ('${CHEFC}','chefc@test.local'), ('${CHEFC2}','chefc2@test.local'), ('${COMPT}','compt@test.local'), ('${CLIENT}','client@test.local'), ('${COMPT3}','compt3@test.local');
  update gfe.profils set role='chef_cabinet', bloque=false where id='${CABINET}';
  update gfe.profils set role='chef_comptable', bloque=false where id in ('${CHEFC}','${CHEFC2}');
  update gfe.profils set role='comptable', bloque=false where id in ('${COMPT}','${COMPT3}');
  insert into gfe.entreprises (id, nom, comptable_id) values ('${E}', 'CLIENT TEST SARL', '${COMPT}');
`);
const q = async (sql, uid) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid||''}', false);`); try { return await db.query(sql); } catch (e) { return { err: e.message.split('\n')[0] }; } finally { await db.exec('reset role;'); } };

let echecs = 0;
const verifie = (nom, ok, detail) => { if (!ok) echecs++; console.log((ok ? 'OK    ' : 'ECHEC ') + nom + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };

// Droits accordés au chef comptable
let r = await q(`select gfe.bloquer_compte('${COMPT}', true)`, CHEFC);
verifie('chef comptable : bloquer un comptable', r.err === undefined, r.err);
await q(`select gfe.bloquer_compte('${COMPT}', false)`, CABINET);
r = await q(`select gfe.bloquer_compte('${CHEFC2}', true)`, CHEFC);
verifie('chef comptable : bloquer un autre chef comptable (levée)', r.err === undefined, r.err);
await q(`select gfe.bloquer_compte('${CHEFC2}', false)`, CABINET);
r = await q(`select gfe.chef_creer_entreprise('NOUVELLE SARL', '${COMPT}')`, CHEFC);
verifie('chef comptable : créer une entreprise', r.err === undefined, r.err ?? r.rows);
r = await q(`select gfe.chef_rattacher_client('client@test.local', '${E}', '${COMPT}', array['stock'])`, CHEFC);
verifie('chef comptable : rattacher un client', r.err === undefined, r.err ?? r.rows);
r = await q(`select count(*)::int n from gfe.lister_clients_cabinet()`, CHEFC);
verifie('chef comptable : liste des clients', r.err === undefined, r.err ?? r.rows);
r = await q(`select count(*)::int n from gfe.lister_comptes_cabinet()`, CHEFC);
verifie('chef comptable : liste des comptes', r.err === undefined, r.err ?? r.rows);
r = await q(`update gfe.rh_reglages set valeur = valeur where false`, CHEFC);
verifie('chef comptable : accès aux paramètres de paie (pas d\'erreur)', r.err === undefined, r.err);
r = await q(`select gfe.definir_role('compt@test.local', 'comptable')`, CHEFC);
verifie('chef comptable : gérer un comptable', r.err === undefined, r.err ?? r.rows);

// Exceptions conservées : nommer ou retirer un chef
r = await q(`select gfe.definir_role('compt@test.local', 'chef_comptable')`, CHEFC);
verifie('chef comptable : nommer un chef comptable refusé', r.err !== undefined && /cabinet/i.test(r.err), r.err ?? 'accepté');
r = await q(`select gfe.retirer_role('${CHEFC2}')`, CHEFC);
verifie('chef comptable : retirer un chef comptable refusé', r.err !== undefined && /cabinet/i.test(r.err), r.err ?? 'accepté');
r = await q(`select gfe.bloquer_compte('${CABINET}', true)`, CHEFC);
verifie('chef comptable : bloquer le chef du cabinet refusé', r.err !== undefined, r.err ?? 'accepté');

// Le chef du cabinet garde tous ses droits
r = await q(`select gfe.definir_role('compt@test.local', 'chef_comptable')`, CABINET);
verifie('chef du cabinet : nommer un chef comptable', r.err === undefined, r.err ?? r.rows);
r = await q(`select gfe.retirer_role('${COMPT}')`, CABINET);
verifie('chef du cabinet : retirer un comptable (suit une entreprise, refusé)', r.err !== undefined, r.err ?? 'accepté');

// Un comptable simple n'a pas ces droits
r = await q(`select gfe.bloquer_compte('${CHEFC}', true)`, COMPT3);
verifie('comptable : bloquer un chef comptable refusé', r.err !== undefined, r.err ?? 'accepté');

console.log(echecs === 0 ? '\nTous les contrôles sont OK.' : `\n${echecs} contrôle(s) en échec.`);
process.exit(echecs ? 1 : 0);
