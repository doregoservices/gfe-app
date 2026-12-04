-- 0029 : un compte retiré par le chef n'est plus client.
-- Nouveau rôle « retire » : compte bloqué, sans accès, absent des listes (clients et comptes du cabinet).
-- Le chef peut le réactiver ensuite (définir_role ou chef_rattacher_client).

-- 1. Autoriser le rôle « retire » (la contrainte existante ne connaît que quatre rôles)
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'gfe.profils'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%chef_cabinet%'
  loop
    execute format('alter table gfe.profils drop constraint %I', c.conname);
  end loop;
end $$;

alter table gfe.profils add constraint profils_role_check
  check (role in ('chef_cabinet', 'chef_comptable', 'comptable', 'entreprise', 'retire'));

-- 2. Retrait : on ne retire pas un comptable qui suit encore des entreprises
create or replace function gfe.retirer_role(p_profil uuid) returns void
language plpgsql security definer set search_path = gfe, public as $$
declare cible text;
begin
  if not gfe.est_chef() then raise exception 'Réservé aux chefs'; end if;
  select role into cible from gfe.profils where id = p_profil;
  if cible is null then raise exception 'Compte introuvable'; end if;
  if cible = 'chef_cabinet' then raise exception 'Le chef du cabinet ne peut pas être retiré'; end if;
  if cible = 'chef_comptable' and not gfe.est_chef_cabinet() then
    raise exception 'Seul le chef du cabinet peut retirer un chef comptable';
  end if;
  if exists (select 1 from gfe.entreprises where comptable_id = p_profil) then
    raise exception 'Ce comptable suit encore des entreprises : réattribuez-les avant de le retirer';
  end if;
  delete from gfe.appartenances where profil_id = p_profil;
  update gfe.profils set role = 'retire', bloque = true where id = p_profil;
end $$;
