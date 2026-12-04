// Test de la migration 0031 : chefs listés comme comptables, création et rattachement avec un chef comptable.
// Lancer : cd tests/pglite && node test_comptables_031.mjs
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
const COMPT = '22222222-2222-2222-2222-222222222222', CLIENT = '33333333-3333-3333-3333-333333333333', E = 'aaaaaaaa-0000-0000-0000-000000000001';
await db.exec(`
  insert into auth.users (id, email) values ('${CABINET}','cabinet@test.local'), ('${CHEFC}','chefc@test.local'), ('${COMPT}','compt@test.local'), ('${CLIENT}','client@test.local');
  update gfe.profils set role='chef_cabinet', bloque=false where id='${CABINET}';
  update gfe.profils set role='chef_comptable', bloque=false where id='${CHEFC}';
  update gfe.profils set role='comptable', bloque=false where id='${COMPT}';
  insert into gfe.entreprises (id, nom, comptable_id) values ('${E}', 'CLIENT TEST SARL', '${COMPT}');
`);
const q = async (sql, uid) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid||''}', false);`); try { return await db.query(sql); } catch (e) { return { err: e.message.split('\n')[0] }; } finally { await db.exec('reset role;'); } };

let echecs = 0;
const verifie = (nom, ok, detail) => { if (!ok) echecs++; console.log((ok ? 'OK    ' : 'ECHEC ') + nom + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };

let r = await q(`select id::text from gfe.lister_comptables()`, CABINET);
const noms = r.rows ? r.rows.map(x => x.id) : [];
verifie('liste des comptables : chef comptable inclus', r.rows && noms.includes(CHEFC), r.err ?? noms);
verifie('liste des comptables : comptable inclus', r.rows && noms.includes(COMPT), r.err ?? noms);
verifie('liste des comptables : chef du cabinet inclus', r.rows && noms.includes(CABINET), r.err ?? noms);

r = await q(`select gfe.chef_creer_entreprise('NOUVELLE SARL', '${CHEFC}')`, CABINET);
verifie('création d\'entreprise avec le chef comptable comme comptable', r.err === undefined, r.err ?? r.rows);

r = await q(`select gfe.chef_rattacher_client('client@test.local', '${E}', '${CHEFC}', array['stock'])`, CABINET);
verifie('rattachement client : chef comptable choisi', r.err === undefined, r.err ?? r.rows);
r = await db.query(`select comptable_id::text from gfe.entreprises where id='${E}'`);
verifie('entreprise suivie par le chef comptable', r.rows[0].comptable_id === CHEFC, r.rows[0]);

r = await q(`select gfe.chef_rattacher_client('client@test.local', '${E}', '${CLIENT}', array['stock'])`, CABINET);
verifie('rattachement : un client ne peut pas être comptable', r.err !== undefined, r.err ?? 'accepté');

console.log(echecs === 0 ? '\nTous les contrôles sont OK.' : `\n${echecs} contrôle(s) en échec.`);
process.exit(echecs ? 1 : 0);
