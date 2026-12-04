// Test de la migration 0027 (paramètres modifiables) sur PGlite (PostgreSQL), schéma auth simulé.
// Lancer : cd tests/pglite && npm install @electric-sql/pglite && node test_parametres_027.mjs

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
const CHEF='11111111-1111-1111-1111-111111111111', COMPT='22222222-2222-2222-2222-222222222222';
await db.exec(`
  insert into auth.users values ('${CHEF}','chef@test.local'), ('${COMPT}','compt@test.local');
  update gfe.profils set role='chef_cabinet' where id='${CHEF}'; update gfe.profils set role='comptable' where id='${COMPT}';
`);
const q = async (sql, uid) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid||''}', false);`); try { return await db.query(sql); } catch(e){ return {err:e.message}; } finally { await db.exec('reset role'); } };
const out = (k,v)=>console.log(k.padEnd(60), JSON.stringify(v));
// 1. non-chef tente de modifier une valeur
let r = await q(`update gfe.rh_reglages set valeur = 99 where cle='base_jours_mois' returning cle`, COMPT);
out('comptable : modif base_jours_mois (attendu 0 ligne)', r.rows ?? r);
r = await q(`update gfe.paie_comptes set compte='99999999' where cle='salaires' returning cle`, COMPT);
out('comptable : modif compte salaires (attendu 0 ligne)', r.rows ?? r);
// 2. chef modifie
r = await q(`update gfe.rh_reglages set valeur = 26 where cle='base_jours_mois' returning cle, valeur`, CHEF);
out('chef : base_jours_mois -> 26', r.rows ?? r);
r = await q(`update gfe.paie_comptes set compte='66110000' where cle='salaires' returning cle, compte`, CHEF);
out('chef : compte salaires -> 66110000', r.rows ?? r);
r = await q(`select count(*)::int n from gfe.parametres_historique`, CHEF);
out('historique (chef voit)', r.rows ?? r);
r = await q(`select count(*)::int n from gfe.parametres_historique`, COMPT);
out('historique (comptable voit, attendu 0)', r.rows ?? r);
// 3. paie : une entreprise, un salarié
await db.exec(`
  insert into gfe.entreprises (id, nom, comptable_id) values ('aaaaaaaa-0000-0000-0000-000000000001','TEST SARL','${COMPT}');
  insert into gfe.salaries (entreprise_id, nom, fonction, branche, categorie, date_entree, mode_paie, salaire_base, transport, personnes_cmu, parts)
  values ('aaaaaaaa-0000-0000-0000-000000000001','SALARIE FICTIF','Test','commerce','2','2026-01-01','mois',150000,10000,0,1);
`);
const E='aaaaaaaa-0000-0000-0000-000000000001';
r = await q(`select gfe.generer_bulletins('${E}', '2026-09-01') n`, COMPT);
out('comptable : génération bulletin sept (mois complet)', r.rows ?? r);
r = await q(`select compte, cote, debit, credit from gfe.v_ecritures_paie where entreprise_id='${E}' order by ecr`, COMPT);
out('écritures PA (comptes lus en table)', (r.rows||[]).map(x=>[x.compte,x.debit,x.credit]));
// salarié entré le 16 : prorata avec base 26
await db.exec(`insert into gfe.salaries (entreprise_id, nom, fonction, branche, categorie, date_entree, mode_paie, salaire_base, transport, personnes_cmu, parts)
  values ('${E}','ENTREE MI-MOIS','Test','commerce','2','2026-09-16','mois',150000,10000,0,1);`);
r = await q(`select gfe.generer_bulletins('${E}', '2026-09-01') n`, COMPT);
r = await q(`select s.nom, b.brut, b.transport from gfe.bulletins_paie b join gfe.salaries s on s.id=b.salarie_id where b.entreprise_id='${E}' order by s.nom`, COMPT);
out('prorata base 26 (entrée le 16/09 : jours = 15 sur 26)', r.rows ?? r);
await db.exec(`reset role`);
