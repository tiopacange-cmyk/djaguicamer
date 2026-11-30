-- ============================================================
-- DJANGUI CMR — Journal d'activité du groupe (traçabilité)
-- À exécuter UNE FOIS dans Supabase → SQL Editor, AVANT de déposer la
-- nouvelle version du site. Peut être relancé. Ne supprime rien.
--
-- • Écrit par la BASE elle-même (déclencheurs sur les tables) : toute
--   opération laisse une trace, même faite en dehors de l'application.
-- • Personne ne peut le modifier ni l'effacer (ni l'administrateur, ni le
--   Président, ni un script lancé dans Supabase).
-- • Gardé 3 ans (les lignes plus anciennes sont retirées automatiquement).
-- • Visible par l'administrateur (et son suppléant), le Président, et le
--   Super Admin (support). Pas dans l'espace des membres. Pas d'alerte SMS.
-- • Pour chaque modification : la valeur AVANT et APRÈS.
-- ============================================================

-- ---------- 1. Table ----------
create table if not exists public.journal_activite (
  id bigint generated always as identity primary key,
  group_id uuid not null,               -- pas de clé étrangère : le journal survit à tout
  created_at timestamptz not null default now(),
  acteur uuid,                          -- auth.uid() ; null = script / système
  acteur_nom text,
  acteur_role text,
  categorie text not null,              -- argent | acces | controle | reglages | connexion | sms
  action text not null,                 -- ex. « Épargne — ajout »
  operation text,                       -- INSERT | UPDATE | DELETE | (vide pour une note)
  table_nom text,
  ligne_id text,
  resume text,
  sensible boolean not null default false,
  avant jsonb,
  apres jsonb
);
create index if not exists journal_activite_groupe_date on public.journal_activite (group_id, created_at desc);

-- ---------- 2. Personne ne modifie ni n'efface ----------
create or replace function public.djangui_journal_intouchable() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('djangui.purge_journal', true), '') = 'oui' then
    return old; -- seule la purge des lignes de plus de 3 ans
  end if;
  raise exception 'Le journal d''activité ne peut être ni modifié ni effacé.';
end $$;
drop trigger if exists djangui_journal_intouchable on public.journal_activite;
create trigger djangui_journal_intouchable before update or delete on public.journal_activite
  for each row execute function public.djangui_journal_intouchable();
drop trigger if exists djangui_journal_pas_de_vidage on public.journal_activite;
create trigger djangui_journal_pas_de_vidage before truncate on public.journal_activite
  for each statement execute function public.djangui_journal_intouchable();

create or replace function public.djangui_journal_purger() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('djangui.purge_journal', 'oui', true);
  delete from journal_activite where created_at < now() - interval '3 years';
  perform set_config('djangui.purge_journal', '', true);
end $$;
revoke all on function public.djangui_journal_purger() from public, anon, authenticated;

-- ---------- 3. Qui peut lire ----------
create or replace function public.djangui_peut_voir_journal(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.djangui_est_super_admin()
    or exists (
      select 1 from group_members gm join profiles p on p.id = gm.profile_id join groups g on g.id = gm.group_id
      where gm.group_id = gid and p.auth_user_id = auth.uid() and gm.statut = 'actif'
        and (gm.is_president or g.administrateur_id = gm.id or g.suppleant_id = gm.id)
    );
$$;
grant execute on function public.djangui_peut_voir_journal(uuid) to authenticated;

alter table public.journal_activite enable row level security;
drop policy if exists djangui_journal_lecture on public.journal_activite;
create policy djangui_journal_lecture on public.journal_activite for select to authenticated
  using (public.djangui_peut_voir_journal(group_id));
revoke insert, update, delete, truncate on public.journal_activite from anon, authenticated;

-- ---------- 4. Outils ----------
-- Groupe d'une ligne : group_id, ou en remontant par membre, épargne, prêt…
create or replace function public.djangui_journal_groupe(ligne jsonb, profondeur int default 0) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare cle text; tbl text; parent jsonb; g uuid;
begin
  if ligne is null then return null; end if;
  if ligne ? 'group_id' and nullif(ligne->>'group_id', '') is not null then return (ligne->>'group_id')::uuid; end if;
  if profondeur > 2 then return null; end if;
  for cle, tbl in select * from (values
      ('membre_id', 'group_members'), ('epargne_id', 'epargnes'), ('pret_id', 'prets'), ('tontine_id', 'tontines'),
      ('tour_id', 'tontine_tours'), ('seance_id', 'seances'), ('type_fonds_id', 'types_fonds'), ('evenement_id', 'assurance_evenements'),
      ('compte_id', 'comptes_bancaires_externes'), ('mouvement_id', 'mouvements_bancaires_externes'), ('depense_id', 'depenses'),
      ('rafraichissement_id', 'rafraichissements'), ('caisse_seance_id', 'caisse_seances'), ('beneficiaire_id', 'group_members'),
      ('avaliste_id', 'group_members'), ('profile_id', null)) as t(c, tb) loop
    if tbl is not null and nullif(ligne->>cle, '') is not null and to_regclass('public.' || tbl) is not null then
      begin
        execute format('select to_jsonb(t) from public.%I t where t.id = $1', tbl) into parent using (ligne->>cle)::uuid;
        g := public.djangui_journal_groupe(parent, profondeur + 1);
        if g is not null then return g; end if;
      exception when others then null;
      end;
    end if;
  end loop;
  return null;
end $$;

-- Nom d'un membre (group_members.id) pour le résumé.
create or replace function public.djangui_journal_nom_membre(mid text) returns text
language sql stable security definer set search_path = public as $$
  select p.nom_complet from group_members gm join profiles p on p.id = gm.profile_id where gm.id::text = mid limit 1;
$$;

-- Écrit une ligne (utilisé par les déclencheurs et par les notes de l'application).
create or replace function public.djangui_journal_ecrire(gid uuid, categorie text, action text, operation text, table_nom text,
  ligne_id text, resume text, sensible boolean, avant jsonb, apres jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); nom text; role text;
begin
  if gid is null then return; end if;
  if uid is null then
    nom := 'Système / Supabase'; role := 'Script';
  else
    select p.nom_complet,
           case when p.is_super_admin then 'Super Admin'
                when g.administrateur_id = gm.id then 'Administrateur'
                when g.suppleant_id = gm.id then 'Suppléant'
                when gm.is_president then 'Président'
                else coalesce(pb.nom, case when gm.id is null then null when gm.is_admin then 'Bureau' else 'Membre' end) end
      into nom, role
    from profiles p
    left join group_members gm on gm.profile_id = p.id and gm.group_id = gid
    left join groups g on g.id = gid
    left join postes_bureau pb on pb.id = gm.poste_id
    where p.auth_user_id = uid limit 1;
  end if;
  insert into journal_activite (group_id, acteur, acteur_nom, acteur_role, categorie, action, operation, table_nom, ligne_id, resume, sensible, avant, apres)
  values (gid, uid, coalesce(nom, 'Inconnu'), role, categorie, action, operation, table_nom, ligne_id, left(resume, 500), coalesce(sensible, false), avant, apres);
  if random() < 0.001 then perform public.djangui_journal_purger(); end if;
end $$;
revoke all on function public.djangui_journal_ecrire(uuid, text, text, text, text, text, text, boolean, jsonb, jsonb) from public, anon, authenticated;

-- ---------- 5. Le déclencheur ----------
-- Libellé et catégorie de chaque table suivie.
create or replace function public.djangui_journal_table(t text, out libelle text, out categorie text)
language sql immutable as $$
  select x.l, x.c from (values
    ('epargne_mouvements', 'Épargne', 'argent'), ('epargnes', 'Épargne (compte)', 'reglages'),
    ('prets', 'Prêt', 'argent'), ('pret_remboursements', 'Remboursement de prêt', 'argent'), ('avalisations', 'Aval de prêt', 'argent'),
    ('compte_reunion_mouvements', 'Compte de la réunion', 'argent'), ('dettes', 'Dette', 'argent'), ('sommes_gardees', 'Somme gardée', 'argent'),
    ('caisse_seances', 'Caisse de séance', 'controle'),
    ('tontines', 'Tontine', 'reglages'), ('tontine_tours', 'Tour de tontine', 'argent'), ('tontine_cotisations', 'Cotisation tontine', 'argent'),
    ('tontine_amendes', 'Amende tontine', 'argent'), ('tontine_redistributions', 'Redistribution commission', 'argent'),
    ('assurance_mouvements', 'Assurance', 'argent'), ('assurance_evenements', 'Événement assurance', 'argent'),
    ('assurance_prelevements', 'Prélèvement assurance', 'argent'), ('assurance_deductions', 'Déduction assurance', 'argent'),
    ('assurance_config', 'Réglages assurance', 'reglages'),
    ('fonds_mouvements', 'Fonds', 'argent'), ('types_fonds', 'Type de fonds', 'reglages'),
    ('depenses', 'Dépense', 'argent'), ('rafraichissements', 'Rafraîchissement', 'argent'),
    ('mouvements_bancaires_externes', 'Dépôt / retrait banque', 'argent'), ('comptes_bancaires_externes', 'Compte bancaire', 'reglages'),
    ('signataires_compte', 'Signataire de compte', 'acces'),
    ('caisse_amendes_mouvements', 'Caisse des amendes', 'argent'), ('seance_amendes', 'Amende de séance', 'argent'),
    ('seances', 'Séance', 'controle'), ('types_amendes_seance', 'Type d''amende', 'reglages'), ('types_depenses', 'Type de dépense', 'reglages'),
    ('categories_frais', 'Catégorie de frais', 'reglages'),
    ('operations_en_attente', 'Lecture / validation', 'controle'),
    ('group_members', 'Membre', 'acces'), ('postes_bureau', 'Poste et droits', 'acces'), ('profiles', 'Profil membre', 'acces'),
    ('groups', 'Groupe', 'reglages'),
    ('sms_mouvements_membres', 'Solde SMS membre', 'sms'), ('sms_prelevements', 'Abonnement SMS', 'sms'), ('sms_abonnements_membres', 'Abonnement SMS (choix)', 'sms')
  ) as x(t, l, c) where x.t = djangui_journal_table.t;
$$;

create or replace function public.djangui_journal_declencheur() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  ignores text[] := array['updated_at', 'solde', 'solde_apres', 'sms_credits', 'created_at'];
  avant jsonb; apres jsonb; ligne jsonb; diff_avant jsonb := '{}'::jsonb; diff_apres jsonb := '{}'::jsonb;
  k text; info record; gid uuid; resume text; sensible boolean := false; act text; nom text; montant text; gids uuid[];
begin
  avant := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  apres := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  ligne := coalesce(apres, avant);
  select * into info from public.djangui_journal_table(tg_table_name);

  if tg_op = 'UPDATE' then
    -- Seulement les colonnes qui ont changé (hors soldes recalculés)
    for k in select key from jsonb_each(apres) loop
      if not (k = any(ignores)) and (avant->k) is distinct from (apres->k) then
        diff_avant := diff_avant || jsonb_build_object(k, avant->k);
        diff_apres := diff_apres || jsonb_build_object(k, apres->k);
      end if;
    end loop;
    if diff_apres = '{}'::jsonb then return null; end if; -- rien d'utile (solde seul)
    avant := diff_avant; apres := diff_apres;
  end if;

  -- Sensible : suppression, annulation, accès et droits.
  sensible := tg_op = 'DELETE'
    or (tg_op = 'UPDATE' and (apres ?| array['is_admin', 'is_president', 'poste_id', 'droits', 'administrateur_id', 'suppleant_id', 'email', 'auth_user_id', 'motif_annulation', 'annule', 'annule_le', 'annule_par', 'annule_motif']
        or coalesce(apres->>'statut', '') ~* 'annul|supprim|inactif|refus'));

  act := coalesce(info.libelle, tg_table_name) || ' — ' ||
         case tg_op when 'INSERT' then 'ajout' when 'DELETE' then 'suppression'
           else case when coalesce(apres->>'statut', '') ~* 'annul' or apres->>'annule' = 'true' then 'annulation' else 'modification' end end;

  -- Résumé lisible : membre · type · montant · nom · statut · motif
  nom := coalesce(public.djangui_journal_nom_membre(coalesce(ligne->>'membre_id', ligne->>'beneficiaire_id', ligne->>'avaliste_id')),
                  case when tg_table_name = 'group_members' then public.djangui_journal_nom_membre(ligne->>'id') end,
                  case when tg_table_name = 'profiles' then ligne->>'nom_complet' end);
  montant := coalesce(ligne->>'montant', ligne->>'montant_garanti', ligne->>'montant_paye');
  resume := concat_ws(' · ',
    nom,
    nullif(coalesce(ligne->>'type', ligne->>'rubrique', ligne->>'motif'), ''),
    case when montant ~ '^-?\d+(\.\d+)?$' and montant::numeric <> 0 then replace(to_char(abs(montant::numeric), 'FM999,999,999,990'), ',', ' ') || ' F' end,
    case when tg_table_name not in ('group_members', 'profiles') then nullif(ligne->>'nom', '') end,
    nullif(coalesce(ligne->>'annule_motif', ligne->>'motif_annulation', ligne->>'motif_abandon'), ''));

  -- Groupe(s) concerné(s)
  if tg_table_name = 'groups' then gids := array[(ligne->>'id')::uuid];
  elsif tg_table_name = 'profiles' then
    select array_agg(gm.group_id) into gids from group_members gm where gm.profile_id = (ligne->>'id')::uuid;
  else
    gid := public.djangui_journal_groupe(ligne);
    gids := case when gid is null then null else array[gid] end;
  end if;
  if gids is null then return null; end if;

  foreach gid in array gids loop
    perform public.djangui_journal_ecrire(gid, coalesce(info.categorie, 'reglages'), act, tg_op, tg_table_name,
      ligne->>'id', resume, sensible, avant, apres);
  end loop;
  return null;
exception when others then
  -- Le journal ne doit JAMAIS bloquer une opération.
  raise warning 'Journal d''activité : % (%)', sqlerrm, tg_table_name;
  return null;
end $$;

-- Pose le déclencheur sur chaque table suivie qui existe dans la base.
do $$
declare t text;
begin
  foreach t in array array['epargne_mouvements', 'epargnes', 'prets', 'pret_remboursements', 'avalisations', 'compte_reunion_mouvements',
    'dettes', 'sommes_gardees', 'caisse_seances', 'tontines', 'tontine_tours', 'tontine_cotisations', 'tontine_amendes', 'tontine_redistributions',
    'assurance_mouvements', 'assurance_evenements', 'assurance_prelevements', 'assurance_deductions', 'assurance_config',
    'fonds_mouvements', 'types_fonds', 'depenses', 'rafraichissements', 'mouvements_bancaires_externes', 'comptes_bancaires_externes',
    'signataires_compte', 'caisse_amendes_mouvements', 'seance_amendes', 'seances', 'types_amendes_seance', 'types_depenses',
    'categories_frais', 'operations_en_attente', 'group_members', 'postes_bureau', 'profiles', 'groups',
    'sms_mouvements_membres', 'sms_prelevements', 'sms_abonnements_membres'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists djangui_journal on public.%I', t);
      execute format('create trigger djangui_journal after insert or update or delete on public.%I for each row execute function public.djangui_journal_declencheur()', t);
    end if;
  end loop;
end $$;

-- ---------- 6. Notes de l'application ----------
-- Ce que la base ne voit pas seule : connexions, mots de passe réinitialisés,
-- accès renvoyés par SMS. Écrites au nom de la personne connectée.
create or replace function public.djangui_journal_noter(gid uuid, categorie text, action text, resume text, sensible boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from group_members gm join profiles p on p.id = gm.profile_id
                 where gm.group_id = gid and p.auth_user_id = auth.uid()) and not public.djangui_est_super_admin() then
    raise exception 'Non autorisé.';
  end if;
  if categorie not in ('connexion', 'acces', 'sms', 'controle') then raise exception 'Catégorie invalide.'; end if;
  perform public.djangui_journal_ecrire(gid, categorie, left(action, 120), null, null, null, resume, sensible, null, null);
end $$;
revoke all on function public.djangui_journal_noter(uuid, text, text, text, boolean) from public, anon;
grant execute on function public.djangui_journal_noter(uuid, text, text, text, boolean) to authenticated;

notify pgrst, 'reload schema';

-- ---------- Vérification ----------
select 'table journal' as controle, count(*) as nb from information_schema.tables where table_schema = 'public' and table_name = 'journal_activite'
union all select 'tables suivies', count(*) from pg_trigger where tgname = 'djangui_journal'
union all select 'verrous', count(*) from pg_trigger where tgname in ('djangui_journal_intouchable', 'djangui_journal_pas_de_vidage');
