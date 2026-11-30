-- ============================================================
-- DJANGUI CMR — Log : accès verrouillé, activé par le Super Admin
-- À exécuter UNE FOIS dans Supabase → SQL Editor (après le script
-- 2026-12-journal-activite.sql), AVANT de déposer la nouvelle version du
-- site. Peut être relancé. Ne supprime rien.
--
-- • La base enregistre TOUJOURS tout (pas de trou dans l'historique).
-- • Ce réglage ne change que l'ACCÈS : tant que le Log d'un groupe est
--   verrouillé, son administrateur et son Président ne peuvent pas le lire
--   (le menu reste visible avec un cadenas).
-- • Seul le Super Admin active ou désactive le Log d'un groupe ; chaque
--   changement est noté dans le journal d'audit.
-- • Nouveaux groupes : verrouillé. ARMENS et ADACY : activés.
-- ============================================================

-- ---------- 1. Réglage ----------
alter table public.groups add column if not exists log_actif boolean not null default false;

-- Groupes actuels activés (une seule fois : seulement à la création du réglage)
do $$ begin
  if not exists (select 1 from public.groups where log_actif) then
    update public.groups set log_actif = true where upper(nom) in ('ARMENS', 'ADACY');
  end if;
end $$;

-- ---------- 2. Lecture du Log : seulement si activé ----------
create or replace function public.djangui_peut_voir_journal(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.djangui_est_super_admin()
    or exists (
      select 1 from group_members gm join profiles p on p.id = gm.profile_id join groups g on g.id = gm.group_id
      where gm.group_id = gid and p.auth_user_id = auth.uid() and gm.statut = 'actif' and g.log_actif
        and (gm.is_president or g.administrateur_id = gm.id or g.suppleant_id = gm.id)
    );
$$;

-- ---------- 3. Activer / désactiver (Super Admin seulement) ----------
-- (le verrou du groupe djangui_garde_groupe refuse déjà ce changement à
-- tout autre compte : log_actif n'est pas dans ses colonnes autorisées)
create or replace function public.djangui_definir_log(gid uuid, actif boolean) returns void
language plpgsql security definer set search_path = public as $$
declare nom_groupe text;
begin
  if not public.djangui_est_super_admin() then raise exception 'Seul le Super Admin active ou désactive le Log d''un groupe.'; end if;
  update groups set log_actif = coalesce(actif, false) where id = gid returning nom into nom_groupe;
  if not found then raise exception 'Groupe introuvable.'; end if;
  begin
    insert into audit_log (group_id, action, detail, type)
    values (gid, case when actif then 'Log activé' else 'Log verrouillé' end, 'Groupe : ' || nom_groupe, 'modification');
  exception when others then null;
  end;
end $$;
revoke all on function public.djangui_definir_log(uuid, boolean) from public, anon;
grant execute on function public.djangui_definir_log(uuid, boolean) to authenticated;

notify pgrst, 'reload schema';

-- ---------- Vérification ----------
select nom as groupe, case when log_actif then 'activé' else 'verrouillé' end as log from public.groups order by nom;
