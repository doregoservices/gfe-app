-- 0036 : suppression d'un compte du plan, seulement s'il n'a aucun mouvement ni usage.
-- Refusé si : solde d'ouverture non nul, utilisé dans une opération ou une saisie du client,
-- sur un tiers, dans les paramètres de l'entreprise, dans la paie ou dans un type d'OD.

create or replace function gfe.supprimer_compte(eid uuid, num text) returns void
language plpgsql security definer set search_path = gfe, public as $$
declare pc gfe.plan_comptes; p gfe.parametres_entreprise; aff text; n int;
begin
  if not gfe.est_comptable_de(eid) then raise exception 'Réservé au comptable de cette entreprise'; end if;
  select * into pc from gfe.plan_comptes where entreprise_id = eid and numero_interne = num;
  if not found then raise exception 'Compte introuvable'; end if;
  aff := pc.numero_affiche;
  if pc.solde_ouverture <> 0 then raise exception 'Le compte % a un solde d''ouverture : mettez-le à zéro avant de le supprimer', aff; end if;
  select count(*) into n from gfe.operations where entreprise_id = eid and categorie in (num, aff);
  if n > 0 then raise exception 'Le compte % est utilisé dans % opération(s)', aff, n; end if;
  select count(*) into n from gfe.saisies_client_compta where entreprise_id = eid and categorie in (num, aff);
  if n > 0 then raise exception 'Le compte % est utilisé dans % saisie(s) du client', aff, n; end if;
  select count(*) into n from gfe.tiers where entreprise_id = eid and (compte_general in (num, aff) or compte_tiers in (num, aff));
  if n > 0 then raise exception 'Le compte % est rattaché à % tiers', aff, n; end if;
  select * into p from gfe.parametres_entreprise where entreprise_id = eid;
  if found and num in (p.caisse, p.banque, p.intermediaire, p.attente, p.proprietaire, p.clients, p.fournisseurs, p.personnel, p.avances, p.cnps, p.its)
     or found and aff in (p.caisse, p.banque, p.intermediaire, p.attente, p.proprietaire, p.clients, p.fournisseurs, p.personnel, p.avances, p.cnps, p.its) then
    raise exception 'Le compte % est un compte de référence des paramètres', aff;
  end if;
  if exists (select 1 from gfe.paie_comptes where compte in (num, aff)) then raise exception 'Le compte % est utilisé par la paie', aff; end if;
  if exists (select 1 from gfe.types_operation where split_part(coalesce(compte_od_debit,''),' ',1) = aff
                                                or split_part(coalesce(compte_od_credit,''),' ',1) = aff) then
    raise exception 'Le compte % est utilisé par un type d''opération (OD)', aff;
  end if;
  delete from gfe.plan_comptes where entreprise_id = eid and numero_interne = num;
end $$;
grant execute on function gfe.supprimer_compte(uuid, text) to authenticated;
