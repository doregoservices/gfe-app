// Test de la migration 0032 : profil et transmission du rôle du chef du cabinet, modules par entreprise.
// Lancer : cd tests/pglite && node test_chef_cabinet_032.mjs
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

const CABINET = '11111111-1111-1111-1111-111111111111', CHEFC = '66666666-6666-6666-6666-666666666666', COMPT = '22222222-2222-2222-2222-222222222222';
const E = 'aaaaaaaa-0000-0000-0000-000000000001';
await db.exec(`
  insert into auth.users (id, email) values ('${CABINET}','cabinet@test.local'), ('${CHEFC}','chefc@test.local'), ('${COMPT}','compt@test.local');
  update gfe.profils set role='chef_cabinet', bloque=false, nom='Ancien' where id='${CABINET}';
  update gfe.profils set role='chef_comptable', bloque=false where id='${CHEFC}';
  update gfe.profils set role='comptable', bloque=false where id='${COMPT}';
  insert into gfe.entreprises (id, nom, comptable_id) values ('${E}', 'CLIENT TEST SARL', '${CABINET}');
`);
const q = async (sql, uid) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid||''}', false);`); try { return await db.query(sql); } catch (e) { return { err: e.message.split('\n')[0] }; } finally { await db.exec('reset role;'); } };

let echecs = 0;
const verifie = (nom, ok, detail) => { if (!ok) echecs++; console.log((ok ? 'OK    ' : 'ECHEC ') + nom + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };

// 1. Profil
let r = await q(`select gfe.chef_modifier_profil('Nabil Dorego')`, CABINET);
verifie('chef du cabinet : modifier son profil', r.err === undefined, r.err);
r = await db.query(`select nom from gfe.profils where id='${CABINET}'`);
verifie('nom mis à jour', r.rows[0].nom === 'Nabil Dorego', r.rows[0]);
r = await q(`select gfe.chef_modifier_profil('X')`, CHEFC);
verifie('chef comptable : modifier le profil du chef du cabinet refusé', r.err !== undefined, r.err ?? 'accepté');

// 2. Modules
r = await q(`select gfe.chef_definir_modules('${E}', array['stock','rh_paie'])`, CHEFC);
verifie('chef comptable : définir les modules d\'une entreprise', r.err === undefined, r.err);
r = await db.query(`select module, actif from gfe.modules_actifs where entreprise_id='${E}' order by module`);
const actifs = r.rows.filter(x => x.actif).map(x => x.module);
verifie('modules : stock et rh_paie actifs, comptabilité inactive', actifs.join() === 'rh_paie,stock', r.rows);
r = await q(`select gfe.chef_definir_modules('${E}', array['stock'])`, COMPT);
verifie('comptable simple : modules refusés', r.err !== undefined, r.err ?? 'accepté');

// 3. Transmission du rôle
r = await q(`select gfe.transmettre_chef_cabinet('compt@test.local')`, CABINET);
verifie('transmission à un comptable simple refusée', r.err !== undefined, r.err ?? 'accepté');
r = await q(`select gfe.transmettre_chef_cabinet('chefc@test.local')`, CHEFC);
verifie('transmission par un chef comptable refusée', r.err !== undefined, r.err ?? 'accepté');
r = await q(`select gfe.transmettre_chef_cabinet('chefc@test.local')`, CABINET);
verifie('transmission à un chef comptable : accepté', r.err === undefined, r.err ?? r.rows);
r = await db.query(`select id::text, role from gfe.profils where id in ('${CABINET}','${CHEFC}') order by id`);
const roles = Object.fromEntries(r.rows.map(x => [x.id, x.role]));
verifie('ancien chef du cabinet : chef comptable (garde son accès de comptable)', roles[CABINET] === 'chef_comptable', roles);
verifie('nouveau chef du cabinet', roles[CHEFC] === 'chef_cabinet', roles);
r = await q(`select gfe.chef_modifier_profil('Ancien chef')`, CABINET);
verifie('ancien chef : plus de droits de chef du cabinet', r.err !== undefined, r.err ?? 'accepté');

console.log(echecs === 0 ? '\nTous les contrôles sont OK.' : `\n${echecs} contrôle(s) en échec.`);
process.exit(echecs ? 1 : 0);
