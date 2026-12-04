-- 0030 : le chef comptable a les mêmes droits que le chef du cabinet,
-- sauf nommer ou retirer un chef (réservé au chef du cabinet).
-- Seule restriction levée : bloquer ou débloquer un chef comptable.
-- Le chef du cabinet reste non bloquable.

create or replace function gfe.bloquer_compte(p_profil uuid, p_bloque boolean) returns void
language plpgsql security definer set search_path = gfe, public as $$
declare cible text;
begin
  if not gfe.est_chef() then raise exception 'Réservé aux chefs'; end if;
  select role into cible from gfe.profils where id = p_profil;
  if cible is null then raise exception 'Compte introuvable'; end if;
  if cible = 'chef_cabinet' then raise exception 'Le chef du cabinet ne peut pas être bloqué'; end if;
  update gfe.profils set bloque = p_bloque where id = p_profil;
end $$;
