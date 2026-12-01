-- ============================================================
-- DJANGUI CMR — Calendrier des séances et rappels SMS automatiques
-- À exécuter UNE FOIS dans Supabase → SQL Editor (après le script
-- 2026-12-solde-sms-membres.sql), AVANT de déposer la nouvelle version du
-- site. Peut être relancé. Ne supprime rien.
--
-- • Chaque groupe règle son rythme (ex. 2e et dernier dimanche du mois),
--   son heure et son lieu : les séances des 3 prochains mois sont créées
--   toutes seules (chacune reste modifiable ou annulable).
-- • Deux rappels possibles (ex. 2 jours avant à 18 h, le jour même à 7 h),
--   envoyés tout seuls par le serveur (tâche Cron de l'hébergement).
-- • 1 SMS pris sur le solde de chaque membre par rappel reçu. Solde à 0 :
--   pas de rappel (noté « Non envoyé — solde SMS épuisé »). Le groupe ne
--   paie jamais à la place du membre.
-- • Jamais deux fois le même rappel ; tout est noté (historique SMS, Log).
-- • Heures du Cameroun (Africa/Douala).
-- ============================================================

-- ---------- 1. Séances : heure et origine ----------
alter table public.seances add column if not exists heure text;               -- '15:00'
alter table public.seances add column if not exists auto boolean not null default false; -- créée par le calendrier

-- ---------- 2. Calendrier du groupe ----------
create table if not exists public.seances_calendrier (
  group_id uuid primary key references public.groups(id) on delete cascade,
  actif boolean not null default false,
  rythme jsonb not null default '{"type": "mensuel", "jour": 0, "rangs": [-1]}'::jsonb,
  -- type : hebdo | quinzaine | mensuel | libre ; jour : 0 = dimanche … 6 = samedi
  -- rangs (mensuel) : 1, 2, 3, 4 ou -1 (= dernier) ; depuis (quinzaine) : date de départ
  heure text not null default '15:00',
  lieu text,
  rappel1_actif boolean not null default true,
  rappel1_jours int not null default 2 check (rappel1_jours between 1 and 7),
  rappel1_heure text not null default '18:00',
  rappel2_actif boolean not null default true,
  rappel2_heure text not null default '07:00',
  modele1 text not null default 'Bonjour {prenom}, {groupe} : séance du {jour} {date} à {heure} {lieu}. Préparez vos cotisations.' || chr(10) || 'by 3TSOLUTION',
  modele2 text not null default 'Bonjour {prenom}, {groupe} : séance aujourd''hui à {heure} {lieu}. Soyez à l''heure.' || chr(10) || 'by 3TSOLUTION',
  updated_at timestamptz not null default now()
);

-- Suivi : un rappel (1 ou 2) par séance, jamais deux fois.
create table if not exists public.seance_rappels (
  seance_id uuid not null references public.seances(id) on delete cascade,
  numero int not null check (numero in (1, 2)),
  group_id uuid not null,
  statut text not null default 'en_cours',    -- en_cours | fait
  prevu_le timestamptz,
  traite_le timestamptz not null default now(),
  nb_envoyes int not null default 0,
  nb_non_envoyes int not null default 0,
  detail text,
  primary key (seance_id, numero)
);

do $$
declare t text;
begin
  foreach t in array array['seances_calendrier', 'seance_rappels'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists djangui_lecture on public.%I', t);
    execute format('create policy djangui_lecture on public.%I for select to authenticated using (public.djangui_est_membre(group_id) or public.djangui_est_super_admin())', t);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- ---------- 3. Dates d'un rythme ----------
create or replace function public.djangui_dates_calendrier(rythme jsonb, debut date, fin date) returns setof date
language plpgsql immutable as $$
declare
  t text := rythme->>'type'; jour int := coalesce((rythme->>'jour')::int, 0);
  m date; d date; r int; premier date; dernier date; depuis date;
begin
  if t = 'hebdo' then
    d := debut + ((jour - extract(dow from debut)::int + 7) % 7);
    while d <= fin loop return next d; d := d + 7; end loop;
  elsif t = 'quinzaine' then
    depuis := coalesce((rythme->>'depuis')::date, debut);
    d := depuis + ((jour - extract(dow from depuis)::int + 7) % 7);
    while d < debut loop d := d + 14; end loop;
    while d <= fin loop return next d; d := d + 14; end loop;
  elsif t = 'mensuel' then
    m := date_trunc('month', debut)::date;
    while m <= fin loop
      premier := m + ((jour - extract(dow from m)::int + 7) % 7);
      dernier := (m + interval '1 month' - interval '1 day')::date;
      dernier := dernier - ((extract(dow from dernier)::int - jour + 7) % 7);
      for r in select (x)::int from jsonb_array_elements_text(coalesce(rythme->'rangs', '[-1]'::jsonb)) x loop
        d := case when r = -1 then dernier else premier + (r - 1) * 7 end;
        if d between debut and fin and date_trunc('month', d) = m then return next d; end if;
      end loop;
      m := (m + interval '1 month')::date;
    end loop;
  end if; -- 'libre' : aucune date automatique
end $$;

-- ---------- 4. Créer les séances des 3 prochains mois ----------
create or replace function public.djangui_generer_seances(gid uuid) returns int
language plpgsql security definer set search_path = public as $$
declare c record; d date; nb int := 0;
        aujourdhui date := (now() at time zone 'Africa/Douala')::date;
begin
  select * into c from seances_calendrier where group_id = gid;
  if not found or not c.actif or c.rythme->>'type' = 'libre' then return 0; end if;
  -- Séances automatiques futures qui ne suivent plus le rythme (et sans rien dedans) : retirées.
  begin
    delete from seances s where s.group_id = gid and s.auto and s.statut = 'à venir' and s.date_seance > aujourdhui
      and s.date_seance not in (select public.djangui_dates_calendrier(c.rythme, aujourdhui, aujourdhui + 92))
      and s.compte_rendu is null
      and not exists (select 1 from seance_rappels r where r.seance_id = s.id);
  exception when others then null; -- une séance déjà utilisée ailleurs reste en place
  end;
  for d in select public.djangui_dates_calendrier(c.rythme, aujourdhui, aujourdhui + 92) loop
    if not exists (select 1 from seances s where s.group_id = gid and s.date_seance = d) then
      insert into seances (group_id, date_seance, heure, lieu, statut, auto) values (gid, d, c.heure, c.lieu, 'à venir', true);
      nb := nb + 1;
    end if;
  end loop;
  return nb;
end $$;

-- ---------- 5. Enregistrer le calendrier (bureau) ----------
create or replace function public.djangui_calendrier_enregistrer(gid uuid, reglages jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare t text := reglages->'rythme'->>'type';
begin
  if not (public.djangui_est_admin(gid) or public.djangui_est_super_admin()) then
    raise exception 'Seul le bureau du groupe règle le calendrier des séances.';
  end if;
  if t not in ('hebdo', 'quinzaine', 'mensuel', 'libre') then raise exception 'Rythme invalide.'; end if;
  if coalesce(reglages->>'heure', '') !~ '^\d{2}:\d{2}$' or coalesce(reglages->>'rappel1_heure', '18:00') !~ '^\d{2}:\d{2}$'
     or coalesce(reglages->>'rappel2_heure', '07:00') !~ '^\d{2}:\d{2}$' then
    raise exception 'Heure invalide (format 15:00).';
  end if;
  insert into seances_calendrier (group_id, actif, rythme, heure, lieu, rappel1_actif, rappel1_jours, rappel1_heure, rappel2_actif, rappel2_heure, modele1, modele2, updated_at)
  values (gid, coalesce((reglages->>'actif')::boolean, false), reglages->'rythme', reglages->>'heure', nullif(trim(reglages->>'lieu'), ''),
          coalesce((reglages->>'rappel1_actif')::boolean, true), coalesce((reglages->>'rappel1_jours')::int, 2), coalesce(reglages->>'rappel1_heure', '18:00'),
          coalesce((reglages->>'rappel2_actif')::boolean, true), coalesce(reglages->>'rappel2_heure', '07:00'),
          left(coalesce(nullif(reglages->>'modele1', ''), 'Bonjour {prenom}, {groupe} : séance du {jour} {date} à {heure} {lieu}.'), 400),
          left(coalesce(nullif(reglages->>'modele2', ''), 'Bonjour {prenom}, {groupe} : séance aujourd''hui à {heure} {lieu}.'), 400), now())
  on conflict (group_id) do update set actif = excluded.actif, rythme = excluded.rythme, heure = excluded.heure, lieu = excluded.lieu,
    rappel1_actif = excluded.rappel1_actif, rappel1_jours = excluded.rappel1_jours, rappel1_heure = excluded.rappel1_heure,
    rappel2_actif = excluded.rappel2_actif, rappel2_heure = excluded.rappel2_heure, modele1 = excluded.modele1, modele2 = excluded.modele2, updated_at = now();
  -- Noté dans le Log (si le journal est installé)
  if to_regprocedure('public.djangui_journal_ecrire(uuid, text, text, text, text, text, text, boolean, jsonb, jsonb)') is not null then
    execute 'select public.djangui_journal_ecrire($1, ''reglages'', ''Calendrier des séances — modification'', ''UPDATE'', ''seances_calendrier'', null, $2, false, null, $3)'
      using gid, case when coalesce((reglages->>'actif')::boolean, false) then 'Rappels automatiques activés' else 'Rappels automatiques désactivés' end, reglages - 'modele1' - 'modele2';
  end if;
  return public.djangui_generer_seances(gid);
end $$;
revoke all on function public.djangui_calendrier_enregistrer(uuid, jsonb) from public, anon;
grant execute on function public.djangui_calendrier_enregistrer(uuid, jsonb) to authenticated;

-- ---------- 6. Serveur (tâche Cron) : rappels à envoyer maintenant ----------
-- Réservé à la clé « service_role » (utilisée seulement par le script du serveur).
-- Renvoie la liste des rappels arrivés à l'heure et les marque « en cours »
-- (un 2e passage du Cron ne les renverra jamais).
create or replace function public.djangui_rappels_a_envoyer() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  maintenant timestamp := now() at time zone 'Africa/Douala';
  c record; s record; n int; prevu timestamp; debut_seance timestamp; prochain timestamp;
  resultat jsonb := '[]'::jsonb; membres jsonb;
begin
  -- génère d'abord les séances à venir de chaque groupe actif
  for c in select group_id from seances_calendrier where actif loop
    perform public.djangui_generer_seances(c.group_id);
  end loop;

  for c in select sc.*, g.nom as nom_groupe, g.sms_sender_id from seances_calendrier sc join groups g on g.id = sc.group_id where sc.actif loop
    for s in select * from seances where group_id = c.group_id and statut = 'à venir'
               and date_seance between maintenant::date and maintenant::date + 8 loop
      debut_seance := s.date_seance + coalesce(nullif(s.heure, ''), c.heure)::time;
      foreach n in array array[1, 2] loop
        if (n = 1 and not c.rappel1_actif) or (n = 2 and not c.rappel2_actif) then continue; end if;
        prevu := case n when 1 then (s.date_seance - c.rappel1_jours) + c.rappel1_heure::time else s.date_seance + c.rappel2_heure::time end;
        -- fenêtre : de l'heure prévue jusqu'au rappel suivant (ou au début de la séance)
        prochain := case when n = 1 and c.rappel2_actif then s.date_seance + c.rappel2_heure::time else debut_seance end;
        if maintenant < prevu or maintenant >= prochain then continue; end if;
        if exists (select 1 from seance_rappels r where r.seance_id = s.id and r.numero = n) then continue; end if;
        insert into seance_rappels (seance_id, numero, group_id, prevu_le) values (s.id, n, c.group_id, prevu at time zone 'Africa/Douala');
        select coalesce(jsonb_agg(jsonb_build_object(
                 'membre_id', gm.id, 'nom', p.nom_complet, 'telephone', p.telephone,
                 'solde', coalesce(cm.solde, 0))), '[]'::jsonb)
          into membres
        from group_members gm join profiles p on p.id = gm.profile_id
        left join sms_comptes_membres cm on cm.membre_id = gm.id
        where gm.group_id = c.group_id and gm.statut = 'actif';
        resultat := resultat || jsonb_build_object(
          'group_id', c.group_id, 'groupe', c.nom_groupe, 'sender_id', c.sms_sender_id,
          'seance_id', s.id, 'numero', n, 'date', s.date_seance, 'heure', coalesce(nullif(s.heure, ''), c.heure),
          'lieu', coalesce(s.lieu, c.lieu), 'modele', case n when 1 then c.modele1 else c.modele2 end, 'membres', membres);
      end loop;
    end loop;
  end loop;
  return resultat;
end $$;

-- Après l'envoi : débite 1 SMS par membre servi, note tout (historique, suivi).
-- lignes : [{ membre_id, telephone, message, statut: envoye|echec|non_envoye, raison }]
create or replace function public.djangui_rappels_terminer(seance uuid, numero int, lignes jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare gid uuid; l jsonb; envoyes int := 0; refuses int := 0;
begin
  select group_id into gid from seance_rappels r where r.seance_id = seance and r.numero = djangui_rappels_terminer.numero;
  if gid is null then raise exception 'Rappel inconnu.'; end if;
  for l in select value from jsonb_array_elements(lignes) loop
    if l->>'statut' = 'envoye' then
      update sms_comptes_membres set solde = greatest(solde - 1, 0), updated_at = now()
      where membre_id = (l->>'membre_id')::uuid and group_id = gid;
      envoyes := envoyes + 1;
    else
      refuses := refuses + 1;
    end if;
    insert into sms_envois (group_id, membre_id, telephone, categorie, libelle, message, statut, raison, envoye_par_nom, payeur)
    values (gid, (l->>'membre_id')::uuid, left(l->>'telephone', 30), 'rappel',
            case numero when 1 then 'Rappel de séance' else 'Rappel de séance (jour J)' end,
            left(coalesce(l->>'message', ''), 1000),
            case when l->>'statut' in ('envoye', 'echec', 'non_envoye') then l->>'statut' else 'echec' end,
            left(l->>'raison', 300), 'Rappel automatique', case when l->>'statut' = 'envoye' then 'membre' end);
  end loop;
  update seance_rappels r set statut = 'fait', traite_le = now(), nb_envoyes = envoyes, nb_non_envoyes = refuses
  where r.seance_id = seance and r.numero = djangui_rappels_terminer.numero;
end $$;

revoke all on function public.djangui_rappels_a_envoyer() from public, anon, authenticated;
revoke all on function public.djangui_rappels_terminer(uuid, int, jsonb) from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.djangui_rappels_a_envoyer() to service_role;
    grant execute on function public.djangui_rappels_terminer(uuid, int, jsonb) to service_role;
  end if;
end $$;

-- ---------- 7. Calendriers de départ (à compléter : heure et lieu, puis activer) ----------
insert into public.seances_calendrier (group_id, actif, rythme)
select id, false, '{"type": "mensuel", "jour": 0, "rangs": [-1]}'::jsonb from public.groups where upper(nom) = 'ADACY'
on conflict (group_id) do nothing;
insert into public.seances_calendrier (group_id, actif, rythme)
select id, false, '{"type": "mensuel", "jour": 0, "rangs": [2, -1]}'::jsonb from public.groups where upper(nom) = 'ARMENS'
on conflict (group_id) do nothing;

notify pgrst, 'reload schema';

-- ---------- Vérification ----------
select g.nom as groupe, sc.rythme::text as rythme, case when sc.actif then 'actif' else 'à compléter puis activer' end as etat
from public.seances_calendrier sc join public.groups g on g.id = sc.group_id order by g.nom;
