// Test de la migration 0029 (compte retiré = rôle « retire », hors listes clients et comptes).
// Lancer : cd tests/pglite && node test_retrait_029.mjs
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
const RETIRE = '55555555-5555-5555-5555-555555555555', CLIENT = '33333333-3333-3333-3333-333333333333';
const E = 'aaaaaaaa-0000-0000-0000-000000000001';
await db.exec(`
  insert into auth.users (id, email) values ('${CHEF}','chef@test.local'), ('${COMPT}','compt@test.local'), ('${RETIRE}','retire@test.local'), ('${CLIENT}','client@test.local');
  update gfe.profils set role='chef_cabinet', bloque=false where id='${CHEF}';
  update gfe.profils set role='comptable', bloque=false where id='${COMPT}';
  insert into gfe.entreprises (id, nom, comptable_id) values ('${E}', 'CLIENT TEST SARL', '${COMPT}');
  update gfe.profils set role='comptable', bloque=false where id='${RETIRE}';
`);
const q = async (sql, uid) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid||''}', false);`); try { return await db.query(sql); } catch (e) { return { err: e.message.split('\n')[0] }; } finally { await db.exec('reset role;'); } };

let echecs = 0;
const verifie = (nom, ok, detail) => { if (!ok) echecs++; console.log((ok ? 'OK    ' : 'ECHEC ') + nom + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };

// 1. Le comptable qui suit une entreprise ne peut pas être retiré tant qu'il la suit
let r = await q(`select gfe.retirer_role('${COMPT}')`, CHEF);
verifie('retrait refusé si le comptable suit encore une entreprise', r.err !== undefined && /réattribuez/i.test(r.err), r.err ?? 'accepté');

// 2. Retrait d'un compte sans entreprise
r = await q(`select gfe.retirer_role('${RETIRE}')`, CHEF);
verifie('chef : retrait accepté', r.err === undefined, r.err);
r = await db.query(`select role, bloque from gfe.profils where id='${RETIRE}'`);
verifie('compte retiré : rôle « retire » et bloqué', r.rows[0].role === 'retire' && r.rows[0].bloque === true, r.rows[0]);

// 3. Hors des listes
r = await q(`select email from gfe.lister_clients_cabinet()`, CHEF);
verifie('absent de la liste des clients', r.rows && !r.rows.some(x => x.email === 'retire@test.local'), r.rows?.map(x => x.email) ?? r.err);
r = await q(`select email from gfe.lister_comptes_cabinet()`, CHEF);
verifie('absent de la liste des comptes du cabinet', r.rows && !r.rows.some(x => x.email === 'retire@test.local'), r.rows?.map(x => x.email) ?? r.err);

// 4. Aucun accès pour le compte retiré
r = await q(`select count(*)::int n from gfe.v_ecritures_paie`, RETIRE);
verifie('compte retiré : aucun accès aux données', r.err !== undefined || (r.rows && r.rows[0].n === 0), r.err ?? r.rows);

// 5. Un comptable ne peut pas retirer
r = await q(`select gfe.retirer_role('${CLIENT}')`, COMPT);
verifie('comptable : retrait refusé', r.err !== undefined && /chef|Réservé/i.test(r.err), r.err ?? 'accepté');

// 6. Réactivation par le chef : rattachement d'un compte retiré
r = await q(`select gfe.chef_rattacher_client('retire@test.local', '${E}', '${COMPT}', array['stock'])`, CHEF);
verifie('réactivation par rattachement du chef', r.err === undefined, r.err ?? r.rows);
r = await db.query(`select role, bloque from gfe.profils where id='${RETIRE}'`);
verifie('après rattachement : rôle client, débloqué', r.rows[0].role === 'entreprise' && r.rows[0].bloque === false, r.rows[0]);

console.log(echecs === 0 ? '\nTous les contrôles sont OK.' : `\n${echecs} contrôle(s) en échec.`);
process.exit(echecs ? 1 : 0);
