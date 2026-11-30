-- ============================================================
-- DJANGUI CMR — Administrateur du groupe (+ suppléant)
-- À exécuter UNE FOIS dans Supabase → SQL Editor, AVANT de déposer
-- la nouvelle version du site. Peut être relancé. Ne supprime rien.
--
-- • Chaque groupe a UN administrateur (choisi par l'assemblée et nommé
--   par le Super Admin) et, s'il le veut, UN suppléant.
-- • Une fois l'administrateur nommé, lui seul (et son suppléant) gère
--   les postes, les droits et les attributions. Le Président n'en a plus
--   la gestion (sauf s'il est lui-même administrateur).
-- • Tant qu'aucun administrateur n'est nommé, l'ancien fonctionnement
--   reste en place (rien ne se bloque).
-- • Le transfert ne change que le rôle : identifiant et mot de passe
--   restent les mêmes.
-- ============================================================

-- ---------- 1. Colonnes ----------
-- Sans clé étrangère vers group_members : une 2e relation groups <-> group_members
-- rendrait ambiguës les lectures « group_members + groups » de l'API
-- (connexion impossible). La cohérence est assurée par les fonctions et
-- le verrou djangui_garde_membre_admin (admin/suppléant non supprimables).
alter table public.groups add column if not exists administrateur_id uuid;
alter table public.groups add column if not exists suppleant_id uuid;
do $$
declare c record;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.groups'::regclass and contype = 'f'
             and confrelid = 'public.group_members'::regclass
  loop
    execute format('alter table public.groups drop constraint %I', c.conname);
  end loop;
end $$;

-- ---------- 2. Rôle de la personne connectée dans un groupe ----------
-- 'titulaire', 'suppleant' ou null.
create or replace function public.djangui_role_admin(gid uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when g.administrateur_id = gm.id then 'titulaire'
    when g.suppleant_id = gm.id then 'suppleant'
  end
  from groups g
  join group_members gm on gm.group_id = g.id
  join profiles p on p.id = gm.profile_id
  where g.id = gid and p.auth_user_id = auth.uid()
    and (g.administrateur_id = gm.id or g.suppleant_id = gm.id)
  limit 1;
$$;
grant execute on function public.djangui_role_admin(uuid) to authenticated;

-- ---------- 3. Qui gère les postes ----------
-- Administrateur nommé : lui et son suppléant seulement (+ Super Admin).
-- Pas encore d'administrateur : l'ancienne règle (Président, poste qui a
-- « postes : valider », ancien compte « accès complet »).
create or replace function public.djangui_gere_postes(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.djangui_est_super_admin()
    or case
      when (select administrateur_id from groups where id = gid) is not null
        then public.djangui_role_admin(gid) is not null
      else exists (
        select 1 from group_members gm join profiles p on p.id = gm.profile_id
        left join postes_bureau pb on pb.id = gm.poste_id
        where gm.group_id = gid and p.auth_user_id = auth.uid()
          and (gm.is_president
               or (gm.poste_id is null and gm.is_admin)
               or pb.droits ->> 'postes' = 'valider'))
    end;
$$;
grant execute on function public.djangui_gere_postes(uuid) to authenticated;

-- Accès « bureau » dans la base (is_admin) : un poste, ou le rôle d'administrateur.
create or replace function public.djangui_doit_etre_admin(membre uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select gm.poste_id is not null or gm.is_president
                     or exists (select 1 from groups g where g.administrateur_id = gm.id or g.suppleant_id = gm.id)
                   from group_members gm where gm.id = membre), false);
$$;

-- ---------- 4. Attribuer un poste (inchangé, sauf l'accès de l'administrateur) ----------
create or replace function public.djangui_attribuer_poste(membre uuid, poste uuid) returns void
language plpgsql security definer set search_path = public as $$
declare gid uuid; pgid uuid; gestionnaires int; a_un_admin boolean;
begin
  select group_id into gid from group_members where id = membre;
  if gid is null then raise exception 'Membre introuvable.'; end if;
  if not public.djangui_gere_postes(gid) then raise exception 'Seul l''administrateur du groupe attribue les postes.'; end if;
  if poste is not null then
    select group_id into pgid from postes_bureau where id = poste;
    if pgid is distinct from gid then raise exception 'Ce poste n''appartient pas à ce groupe.'; end if;
  end if;
  update group_members set
    poste_id = poste,
    type_membre = case when poste is null then 'Membre simple' else 'Membre du bureau' end,
    is_admin = (poste is not null)
  where id = membre;
  -- L'administrateur et son suppléant gardent leur accès, même sans poste.
  update group_members set is_admin = true where id = membre and public.djangui_doit_etre_admin(membre);
  select administrateur_id is not null into a_un_admin from groups where id = gid;
  if not a_un_admin then
    -- Il doit toujours rester quelqu'un qui gère les postes du groupe.
    select count(*) into gestionnaires from group_members gm left join postes_bureau pb on pb.id = gm.poste_id
    where gm.group_id = gid and gm.statut = 'actif'
      and (gm.is_president or (gm.poste_id is null and gm.is_admin) or pb.droits ->> 'postes' = 'valider');
    if gestionnaires = 0 then raise exception 'Impossible : plus personne ne pourrait gérer les postes du groupe.'; end if;
  end if;
end $$;
grant execute on function public.djangui_attribuer_poste(uuid, uuid) to authenticated;

-- ---------- 5. Changer l'administrateur / le suppléant (cœur commun) ----------
create or replace function public.djangui_appliquer_admins(gid uuid, nouvel_admin uuid, nouveau_suppleant uuid) returns void
language plpgsql security definer set search_path = public as $$
declare ancien_admin uuid; ancien_suppleant uuid; m uuid;
begin
  if nouvel_admin is null then raise exception 'Choisis l''administrateur du groupe.'; end if;
  if nouveau_suppleant = nouvel_admin then raise exception 'Le suppléant doit être une autre personne que l''administrateur.'; end if;
  foreach m in array array_remove(array[nouvel_admin, nouveau_suppleant], null) loop
    if not exists (select 1 from group_members where id = m and group_id = gid and statut = 'actif') then
      raise exception 'L''administrateur et le suppléant doivent être des membres actifs de ce groupe.';
    end if;
  end loop;
  select administrateur_id, suppleant_id into ancien_admin, ancien_suppleant from groups where id = gid for update;
  perform set_config('djangui.changement_admin', 'oui', true);
  update groups set administrateur_id = nouvel_admin, suppleant_id = nouveau_suppleant where id = gid;
  -- Accès dans la base : les nouveaux l'ont, les anciens le gardent seulement s'ils ont un poste.
  update group_members set is_admin = true where id in (nouvel_admin, nouveau_suppleant);
  update group_members gm set is_admin = public.djangui_doit_etre_admin(gm.id)
  where gm.id in (ancien_admin, ancien_suppleant) and gm.id not in (nouvel_admin, coalesce(nouveau_suppleant, nouvel_admin));
  perform set_config('djangui.changement_admin', '', true);
end $$;
revoke all on function public.djangui_appliquer_admins(uuid, uuid, uuid) from public, anon, authenticated;

-- Super Admin : nommer l'administrateur et le suppléant (décision de l'assemblée).
create or replace function public.djangui_nommer_administrateurs(gid uuid, admin uuid, suppleant uuid, motif text default null) returns void
language plpgsql security definer set search_path = public as $$
declare premier boolean;
begin
  if not public.djangui_est_super_admin() then raise exception 'Seul le Super Admin nomme l''administrateur d''un groupe.'; end if;
  select administrateur_id is null into premier from groups where id = gid;
  if premier is null then raise exception 'Groupe introuvable.'; end if;
  if not premier and coalesce(trim(motif), '') = '' then raise exception 'Indique le motif du changement d''administrateur.'; end if;
  perform public.djangui_appliquer_admins(gid, admin, suppleant);
  -- Première nomination : les anciens comptes « accès complet » sans poste
  -- perdent cet accès (l'administrateur gère désormais le groupe).
  if premier then
    update group_members gm set is_admin = false
    where gm.group_id = gid and gm.poste_id is null and gm.is_admin and not gm.is_president
      and gm.id not in (admin, coalesce(suppleant, admin));
  end if;
  begin
    insert into audit_log (group_id, action, detail, type)
    values (gid, case when premier then 'Administrateur nommé' else 'Administrateur changé' end,
            'Administrateur : ' || coalesce((select p.nom_complet from group_members gm join profiles p on p.id = gm.profile_id where gm.id = admin), '?')
            || ' · Suppléant : ' || coalesce((select p.nom_complet from group_members gm join profiles p on p.id = gm.profile_id where gm.id = suppleant), 'aucun')
            || coalesce(' · Motif : ' || nullif(trim(motif), ''), ''), 'modification');
  exception when others then null; -- le journal ne doit jamais bloquer la nomination
  end;
end $$;
grant execute on function public.djangui_nommer_administrateurs(uuid, uuid, uuid, text) to authenticated;

-- L'administrateur transfère son rôle (il garde son compte et son poste).
create or replace function public.djangui_transferer_administrateur(gid uuid, nouveau uuid) returns void
language plpgsql security definer set search_path = public as $$
declare suppl uuid;
begin
  if public.djangui_role_admin(gid) is distinct from 'titulaire' and not public.djangui_est_super_admin() then
    raise exception 'Seul l''administrateur du groupe peut transférer son rôle.';
  end if;
  select suppleant_id into suppl from groups where id = gid;
  -- Si le suppléant devient administrateur, la place de suppléant se libère.
  perform public.djangui_appliquer_admins(gid, nouveau, case when suppl = nouveau then null else suppl end);
end $$;
grant execute on function public.djangui_transferer_administrateur(uuid, uuid) to authenticated;

-- L'administrateur choisit (ou retire) son suppléant.
create or replace function public.djangui_definir_suppleant(gid uuid, suppleant uuid) returns void
language plpgsql security definer set search_path = public as $$
declare adm uuid;
begin
  if public.djangui_role_admin(gid) is distinct from 'titulaire' and not public.djangui_est_super_admin() then
    raise exception 'Seul l''administrateur du groupe choisit son suppléant.';
  end if;
  select administrateur_id into adm from groups where id = gid;
  if adm is null then raise exception 'Le groupe n''a pas encore d''administrateur.'; end if;
  perform public.djangui_appliquer_admins(gid, adm, suppleant);
end $$;
grant execute on function public.djangui_definir_suppleant(uuid, uuid) to authenticated;

-- ---------- 6. Verrous ----------
-- Groupe : les colonnes administrateur / suppléant ne changent que par les fonctions ci-dessus.
create or replace function public.djangui_garde_groupe() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  autorises text[] := array['sms_credits', 'regles_groupe', 'updated_at'];
begin
  if (new.administrateur_id is distinct from old.administrateur_id or new.suppleant_id is distinct from old.suppleant_id)
     and coalesce(current_setting('djangui.changement_admin', true), '') <> 'oui' and auth.uid() is not null then
    raise exception 'L''administrateur se change depuis « Postes et droits » (transfert) ou par le Super Admin.';
  end if;
  if coalesce(current_setting('djangui.changement_admin', true), '') = 'oui' then
    autorises := autorises || array['administrateur_id', 'suppleant_id'];
  end if;
  -- Scripts lancés depuis Supabase et Super Admin : libres.
  if auth.uid() is null or public.djangui_est_super_admin() then return new; end if;
  -- Les autres ne changent que le crédit SMS (à la baisse) et les réglages.
  if (to_jsonb(new) - autorises) is distinct from (to_jsonb(old) - autorises) then
    raise exception 'Seul le Super Admin peut modifier ces informations du groupe.';
  end if;
  if coalesce(new.sms_credits, 0) > coalesce(old.sms_credits, 0) then
    raise exception 'Seul le Super Admin peut ajouter des crédits SMS.';
  end if;
  return new;
end $$;
drop trigger if exists djangui_garde_groupe on public.groups;
create trigger djangui_garde_groupe before update on public.groups
  for each row execute function public.djangui_garde_groupe();

-- Membres : l'administrateur et le suppléant ne peuvent être ni supprimés,
-- ni désactivés, ni privés de leur accès (il faut d'abord transférer le rôle).
create or replace function public.djangui_garde_membre_admin() returns trigger
language plpgsql security definer set search_path = public as $$
declare role_ text;
begin
  select case when g.administrateur_id = old.id then 'l''administrateur' when g.suppleant_id = old.id then 'le suppléant' end
    into role_ from groups g where g.id = old.group_id;
  if role_ is null then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    raise exception 'Ce membre est % du groupe : transférez d''abord ce rôle avant de le supprimer.', role_;
  end if;
  if new.statut is distinct from 'actif' or new.group_id is distinct from old.group_id then
    raise exception 'Ce membre est % du groupe : transférez d''abord ce rôle avant de le désactiver.', role_;
  end if;
  if not coalesce(new.is_admin, false) then new.is_admin := true; end if;
  return new;
end $$;
drop trigger if exists djangui_garde_membre_admin on public.group_members;
create trigger djangui_garde_membre_admin before update or delete on public.group_members
  for each row execute function public.djangui_garde_membre_admin();

-- Messages des anciens verrous : « l'administrateur » au lieu du « Président ».
create or replace function public.djangui_garde_postes() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return coalesce(new, old); end if;
  if not public.djangui_gere_postes(coalesce(new.group_id, old.group_id)) then
    raise exception 'Seul l''administrateur du groupe modifie les postes et leurs droits.';
  end if;
  if tg_op = 'DELETE' and exists (select 1 from group_members where poste_id = old.id) then
    raise exception 'Ce poste est attribué à un membre : retirez-le d''abord.';
  end if;
  return coalesce(new, old);
end $$;

create or replace function public.djangui_garde_membre_poste() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or public.djangui_est_super_admin() then return new; end if;
  if coalesce(current_setting('djangui.changement_admin', true), '') = 'oui' then return new; end if;
  if tg_op = 'INSERT' then
    if (new.poste_id is not null or coalesce(new.is_admin, false) or coalesce(new.is_president, false))
       and not public.djangui_gere_postes(new.group_id) then
      raise exception 'Seul l''administrateur du groupe attribue un poste au bureau.';
    end if;
  elsif (new.poste_id is distinct from old.poste_id or new.is_admin is distinct from old.is_admin
         or new.is_president is distinct from old.is_president or new.group_id is distinct from old.group_id)
        and not public.djangui_gere_postes(old.group_id) then
    raise exception 'Seul l''administrateur du groupe change les postes et les accès du bureau.';
  end if;
  return new;
end $$;

-- ---------- Vérification ----------
select 'colonnes' as controle, count(*) as nb from information_schema.columns
  where table_schema = 'public' and table_name = 'groups' and column_name in ('administrateur_id', 'suppleant_id')
union all select 'fonctions', count(*) from pg_proc
  where proname in ('djangui_role_admin', 'djangui_nommer_administrateurs', 'djangui_transferer_administrateur', 'djangui_definir_suppleant')
union all select 'verrous', count(*) from pg_trigger where tgname in ('djangui_garde_groupe', 'djangui_garde_membre_admin')
union all select 'liens en trop (doit être 0)', count(*) from pg_constraint
  where conrelid = 'public.groups'::regclass and contype = 'f' and confrelid = 'public.group_members'::regclass;
notify pgrst, 'reload schema';
