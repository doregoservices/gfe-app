// Test de la migration 0036 : suppression d'un compte sans mouvement ni usage.
// Lancer : cd tests/pglite && node test_suppression_compte_036.mjs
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
const COMPT = '22222222-2222-2222-2222-222222222222', CLIENT = '33333333-3333-3333-3333-333333333333';
const E = 'aaaaaaaa-0000-0000-0000-000000000001';
await db.exec(`
  insert into auth.users (id, email) values ('${COMPT}','compt@test.local'), ('${CLIENT}','client@test.local');
  update gfe.profils set role='comptable', bloque=false where id='${COMPT}';
  update gfe.profils set role='entreprise', bloque=false where id='${CLIENT}';
  insert into gfe.entreprises (id, nom, comptable_id) values ('${E}', 'TEST SARL', '${COMPT}');
  insert into gfe.parametres_entreprise (entreprise_id) values ('${E}') on conflict do nothing;
  insert into gfe.plan_comptes (entreprise_id, numero_interne, numero_affiche, libelle, nature) values
    ('${E}','70600000','706000','TEST LIBRE','Produits'),
    ('${E}','70700000','707000','SOLDE NON NUL','Produits'),
    ('${E}','70800000','708000','TIERS LIE','Produits'),
    ('${E}','70900000','709000','CAISSE REF','Actifs');
  update gfe.plan_comptes set solde_ouverture = 500 where numero_interne = '70700000';
  insert into gfe.tiers (entreprise_id, code, nom, type, compte_general) values ('${E}','T1','CLIENT X','Client','70800000');
  update gfe.parametres_entreprise set caisse = '70900000' where entreprise_id = '${E}';
`);
const q = async (sql, uid) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid||''}', false);`); try { return await db.query(sql); } catch (e) { return { err: e.message.split('\n')[0] }; } finally { await db.exec('reset role;'); } };
let echecs = 0;
const verifie = (nom, ok, detail) => { if (!ok) echecs++; console.log((ok ? 'OK    ' : 'ECHEC ') + nom + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };
const existe = async (num) => (await db.query(`select count(*)::int n from gfe.plan_comptes where entreprise_id='${E}' and numero_interne='${num}'`)).rows[0].n === 1;

let r = await q(`select gfe.supprimer_compte('${E}','70600000')`, CLIENT);
verifie('client : suppression refusée', r.err !== undefined, r.err);
r = await q(`select gfe.supprimer_compte('${E}','70600000')`, COMPT);
verifie('compte libre sans mouvement : supprimé', r.err === undefined && !(await existe('70600000')), r.err);
r = await q(`select gfe.supprimer_compte('${E}','70700000')`, COMPT);
verifie('solde d\'ouverture non nul : refusé', r.err !== undefined && await existe('70700000'), r.err);
r = await q(`select gfe.supprimer_compte('${E}','70800000')`, COMPT);
verifie('compte rattaché à un tiers : refusé', r.err !== undefined && await existe('70800000'), r.err);
r = await q(`select gfe.supprimer_compte('${E}','70900000')`, COMPT);
verifie('compte de référence (caisse) : refusé', r.err !== undefined && await existe('70900000'), r.err);
r = await q(`select gfe.supprimer_compte('${E}','99999999')`, COMPT);
verifie('compte inconnu : refusé', r.err !== undefined, r.err);
console.log(echecs ? `\n${echecs} ECHEC(S)` : '\nTous les contrôles sont OK');
process.exit(echecs ? 1 : 0);
