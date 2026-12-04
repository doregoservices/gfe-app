// Test de la migration 0033 : saisie comptable par le client, validation et rejet par le comptable.
// Lancer : cd tests/pglite && node test_saisie_client_033.mjs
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
  insert into gfe.modules_actifs (entreprise_id, module, actif) values ('${E}','comptabilite',true), ('${E}','stock',false)
    on conflict do nothing;
  update gfe.modules_actifs set actif=true where entreprise_id='${E}' and module='comptabilite';
  update gfe.modules_actifs set actif=false where entreprise_id='${E}' and module='stock';
  update gfe.modules_actifs set actif=false where entreprise_id='${E2}' and module='comptabilite';
`);
const q = async (sql, uid) => { await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid||''}', false);`); try { return await db.query(sql); } catch (e) { return { err: e.message.split('\n')[0] }; } finally { await db.exec('reset role;'); } };

let echecs = 0;
const verifie = (nom, ok, detail) => { if (!ok) echecs++; console.log((ok ? 'OK    ' : 'ECHEC ') + nom + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')); };
const ins = (ent, extra = {}, uid = CLIENT) => {
  const v = { entreprise_id: ent, date_operation: '2026-09-10', type_code: 'AUT', mode: 'Espèces', libelle: 'Frais divers', montant: 15000, statut: 'en_attente', saisi_par: uid, ...extra };
  const cols = Object.keys(v).join(','), vals = Object.values(v).map(x => x === null ? 'null' : typeof x === 'number' ? x : `'${x}'`).join(',');
  return q(`insert into gfe.saisies_client_compta (${cols}) values (${vals}) returning id`, uid);
};

// 1. Client : saisie en attente OK
let r = await ins(E);
verifie('client : saisie en attente acceptée', r.err === undefined, r.err);
const S1 = r.rows?.[0]?.id;
// 2. Client : pas de statut validé à la saisie
r = await ins(E, { statut: 'validee' });
verifie('client : statut validé refusé à la saisie', r.err !== undefined);
// 3. Client : pas de saisie sur un autre usager (saisi_par)
r = await ins(E, {}, AUTRE);
verifie('client : saisi_par d\'un autre refusé', r.err !== undefined);
// 4. Module comptabilité inactif : refus
r = await ins(E2);
verifie('module comptabilité inactif : saisie refusée', r.err !== undefined);
// 5. Montant nul refusé
r = await ins(E, { montant: 0 });
verifie('montant nul refusé', r.err !== undefined);
// 6. Client : lecture de ses saisies
r = await q(`select count(*)::int n from gfe.saisies_client_compta where entreprise_id='${E}'`, CLIENT);
verifie('client : voit ses saisies', r.rows?.[0]?.n === 1, r.rows?.[0]);
// 7. Client : pas de modification directe
r = await q(`update gfe.saisies_client_compta set montant=1 where id='${S1}'`, CLIENT);
verifie('client : modification directe refusée (aucun effet)', r.err !== undefined || r.affectedRows === 0 || r.rows === undefined, r);
// 8. Client : pas de validation
r = await q(`select gfe.valider_saisie_client('${S1}')`, CLIENT);
verifie('client : validation refusée', r.err !== undefined, r.err);
// 9. Autre entreprise : pas de lecture
r = await q(`select count(*)::int n from gfe.saisies_client_compta`, AUTRE);
verifie('autre entreprise : ne voit pas la saisie', r.rows?.[0]?.n === 0, r.rows?.[0]);
// 10. Comptable : valide -> opération créée dans le journal
r = await q(`select gfe.valider_saisie_client('${S1}') as op`, COMPT);
verifie('comptable : validation OK', r.err === undefined, r.err);
const OP = r.rows?.[0]?.op;
r = await q(`select statut, operation_id is not null as lie from gfe.saisies_client_compta where id='${S1}'`, COMPT);
verifie('saisie passe à validee et reliée à l\'opération', r.rows?.[0]?.statut === 'validee' && r.rows?.[0]?.lie === true, r.rows?.[0]);
r = await q(`select count(*)::int n from gfe.operations where id='${OP}' and libelle='Frais divers' and montant=15000`, COMPT);
verifie('opération créée avec les bons montants', r.rows?.[0]?.n === 1, r.rows?.[0]);
r = await q(`select count(*)::int n from gfe.v_ecritures where operation_id='${OP}'`, COMPT);
verifie('écritures générées par le moteur', (r.rows?.[0]?.n ?? 0) > 0, r.rows?.[0] ?? r.err);
// 11. Déjà traitée : pas de double validation
r = await q(`select gfe.valider_saisie_client('${S1}')`, COMPT);
verifie('double validation refusée', r.err !== undefined, r.err);
// 12. Rejet sans motif refusé
r = await ins(E);
const S2 = r.rows?.[0]?.id;
r = await q(`select gfe.rejeter_saisie_client('${S2}', '  ')`, COMPT);
verifie('rejet sans motif refusé', r.err !== undefined, r.err);
// 13. Rejet par client refusé
r = await q(`select gfe.rejeter_saisie_client('${S2}', 'doublon')`, CLIENT);
verifie('client : rejet refusé', r.err !== undefined, r.err);
// 14. Rejet par comptable avec motif
r = await q(`select gfe.rejeter_saisie_client('${S2}', 'pièce manquante')`, COMPT);
verifie('comptable : rejet avec motif OK', r.err === undefined, r.err);
r = await q(`select statut, motif_rejet from gfe.saisies_client_compta where id='${S2}'`, COMPT);
verifie('saisie rejetée avec son motif', r.rows?.[0]?.statut === 'rejetee' && r.rows?.[0]?.motif_rejet === 'pièce manquante', r.rows?.[0]);
// 15. Aucune opération créée pour le rejet
r = await q(`select count(*)::int n from gfe.operations where entreprise_id='${E}'`, COMPT);
verifie('rejet : aucune opération créée', r.rows?.[0]?.n === 1, r.rows?.[0]);

console.log(echecs ? `\n${echecs} ECHEC(S)` : '\nTous les contrôles sont OK');
process.exit(echecs ? 1 : 0);
