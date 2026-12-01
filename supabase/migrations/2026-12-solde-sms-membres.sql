-- ============================================================
-- DJANGUI CMR — Solde SMS par membre
-- À exécuter UNE FOIS dans Supabase → SQL Editor, AVANT de déposer la
-- nouvelle version du site. Peut être relancé. Ne supprime rien.
--
-- • Le groupe achète des SMS au Super Admin : c'est son STOCK
--   (groups.sms_credits).
-- • Il les revend à ses membres (abonnement du mois, recharge, ou offert) :
--   le membre est crédité, le stock du groupe débité du même nombre, et
--   l'argent payé entre dans la caisse SMS (espèces ou retiré de l'épargne).
-- • Réglage du groupe « Qui paie les SMS d'opérations ? » :
--     'groupe' (par défaut, comme avant) : tout est pris sur le stock ;
--     'membre' : 1 SMS d'opération = 1 SMS pris sur le solde du membre
--                concerné ; solde à 0 = rien n'est envoyé.
--   Bienvenue, accès et rappels restent payés par le groupe.
-- • Les SMS non utilisés restent sur le solde (report d'un mois à l'autre).
-- • Corrige le double décompte : un SMS payé par le membre n'est plus
--   retiré une 2e fois du stock du groupe.
-- ============================================================

-- ---------- 1. Réglage du groupe ----------
alter table public.groups add column if not exists sms_mode text not null default 'groupe';
do $$ begin
  alter table public.groups add constraint groups_sms_mode_check check (sms_mode in ('groupe', 'membre'));
exception when duplicate_object then null; end $$;

-- ---------- 2. Soldes et mouvements ----------
create table if not exists public.sms_comptes_membres (
  membre_id uuid primary key references public.group_members(id) on delete cascade,
  group_id uuid not null references public.groups(id) on delete cascade,
  solde int not null default 0 check (solde >= 0),
  updated_at timestamptz not null default now()
);
create index if not exists sms_comptes_membres_groupe on public.sms_comptes_membres (group_id);

create table if not exists public.sms_mouvements_membres (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  membre_id uuid not null references public.group_members(id) on delete cascade,
  delta int not null,
  motif text not null check (motif in ('abonnement', 'recharge', 'offert', 'correction')),
  mois text,
  montant numeric not null default 0,
  mode_paiement text,
  solde_apres int not null,
  par uuid,
  par_nom text,
  created_at timestamptz not null default now()
);
create index if not exists sms_mouvements_membres_groupe on public.sms_mouvements_membres (group_id, created_at desc);
create index if not exists sms_mouvements_membres_membre on public.sms_mouvements_membres (membre_id, created_at desc);

-- Qui paie chaque SMS noté dans l'historique.
alter table public.sms_envois add column if not exists payeur text;

-- Lecture : le bureau du groupe, le Super Admin, et le membre lui-même.
-- Écriture : seulement par les fonctions ci-dessous.
create or replace function public.djangui_est_moi(membre uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from group_members gm join profiles p on p.id = gm.profile_id
                 where gm.id = membre and p.auth_user_id = auth.uid());
$$;
grant execute on function public.djangui_est_moi(uuid) to authenticated;

do $$
declare t text;
begin
  foreach t in array array['sms_comptes_membres', 'sms_mouvements_membres'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists djangui_lecture on public.%I', t);
    execute format('create policy djangui_lecture on public.%I for select to authenticated using (public.djangui_est_admin(group_id) or public.djangui_est_super_admin() or public.djangui_est_moi(membre_id))', t);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- ---------- 3. Verrou du groupe : réglages SMS modifiables par le bureau ----------
-- (reprend la version du script administrateur, en ajoutant les réglages SMS)
create or replace function public.djangui_garde_groupe() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  autorises text[] := array['sms_credits', 'regles_groupe', 'updated_at', 'sms_mode', 'sms_abonnement_prix_mensuel', 'sms_abonnement_credits'];
begin
  if (new.administrateur_id is distinct from old.administrateur_id or new.suppleant_id is distinct from old.suppleant_id)
     and coalesce(current_setting('djangui.changement_admin', true), '') <> 'oui' and auth.uid() is not null then
    raise exception 'L''administrateur se change depuis « Postes et droits » (transfert) ou par le Super Admin.';
  end if;
  if coalesce(current_setting('djangui.changement_admin', true), '') = 'oui' then
    autorises := autorises || array['administrateur_id', 'suppleant_id'];
  end if;
  if auth.uid() is null or public.djangui_est_super_admin() then return new; end if;
  if (to_jsonb(new) - autorises) is distinct from (to_jsonb(old) - autorises) then
    raise exception 'Seul le Super Admin peut modifier ces informations du groupe.';
  end if;
  if coalesce(new.sms_credits, 0) > coalesce(old.sms_credits, 0) then
    raise exception 'Seul le Super Admin peut ajouter des crédits SMS.';
  end if;
  if (new.sms_mode is distinct from old.sms_mode or new.sms_abonnement_prix_mensuel is distinct from old.sms_abonnement_prix_mensuel
      or new.sms_abonnement_credits is distinct from old.sms_abonnement_credits) and not public.djangui_est_admin(new.id) then
    raise exception 'Seul le bureau du groupe change les réglages SMS.';
  end if;
  return new;
end $$;

-- ---------- 4. Créditer un membre (abonnement / recharge / offert) ----------
-- Une seule opération : stock du groupe -nb, solde du membre +nb, mouvement,
-- caisse SMS +montant, épargne -montant si payé par l'épargne, et ligne
-- sms_prelevements pour l'abonnement du mois.
create or replace function public.djangui_sms_crediter_membre(
  gid uuid, membre uuid, nb int, motif text, montant numeric default 0,
  mode_paiement text default 'espèces', epargne uuid default null, mois text default null
) returns int
language plpgsql security definer set search_path = public as $$
declare stock int; nouveau int; nom text; m numeric := coalesce(montant, 0);
begin
  if not (public.djangui_est_admin(gid) or public.djangui_est_super_admin()) then
    raise exception 'Seul le bureau du groupe vend des SMS aux membres.';
  end if;
  if motif not in ('abonnement', 'recharge', 'offert') then raise exception 'Motif invalide.'; end if;
  if nb is null or nb < 1 or nb > 100000 then raise exception 'Nombre de SMS invalide.'; end if;
  if m < 0 then raise exception 'Montant invalide.'; end if;
  if motif = 'offert' then m := 0; end if;
  if not exists (select 1 from group_members where id = membre and group_id = gid) then
    raise exception 'Membre introuvable dans ce groupe.';
  end if;
  if motif = 'abonnement' then
    if mois is null or mois !~ '^\d{4}-\d{2}$' then raise exception 'Mois invalide.'; end if;
    if exists (select 1 from sms_prelevements p where p.group_id = gid and p.membre_id = membre and p.mois = djangui_sms_crediter_membre.mois) then
      raise exception 'L''abonnement de ce mois est déjà prélevé pour ce membre.';
    end if;
  end if;

  -- Stock du groupe (verrouillé le temps de l'opération)
  select coalesce(sms_credits, 0) into stock from groups where id = gid for update;
  if stock < nb then
    raise exception 'Stock SMS du groupe insuffisant : % SMS restants pour % demandés. Rechargez le stock auprès du Super Admin.', stock, nb;
  end if;
  update groups set sms_credits = stock - nb where id = gid;

  insert into sms_comptes_membres (membre_id, group_id, solde) values (membre, gid, nb)
  on conflict (membre_id) do update set solde = sms_comptes_membres.solde + nb, updated_at = now()
  returning solde into nouveau;

  select nom_complet into nom from profiles where auth_user_id = auth.uid() limit 1;
  insert into sms_mouvements_membres (group_id, membre_id, delta, motif, mois, montant, mode_paiement, solde_apres, par, par_nom)
  values (gid, membre, nb, motif, djangui_sms_crediter_membre.mois, m, case when m > 0 then mode_paiement end, nouveau, auth.uid(), nom);

  if m > 0 then
    if mode_paiement = 'déduit banque' then
      if epargne is null then raise exception 'Choisis l''épargne à débiter.'; end if;
      perform public.djangui_executer_operations(gid, jsonb_build_array(jsonb_build_object(
        'op', 'epargne', 'epargne_id', epargne, 'membre_id', membre, 'type', 'Retrait', 'montant', m, 'delta', -m,
        'date', current_date, 'mode_paiement', 'prelevement')));
    elsif mode_paiement is distinct from 'espèces' then
      raise exception 'Mode de paiement invalide.';
    end if;
    -- L'argent entre dans la caisse SMS (quel que soit le mode).
    update caisse_sms set solde = coalesce(solde, 0) + m where group_id = gid;
    if not found then insert into caisse_sms (group_id, solde) values (gid, m); end if;
  end if;

  if motif = 'abonnement' then
    insert into sms_prelevements (group_id, membre_id, mois, montant, mode_paiement, epargne_id)
    values (gid, membre, djangui_sms_crediter_membre.mois, m, mode_paiement, case when mode_paiement = 'déduit banque' then epargne end);
  end if;
  return nouveau;
end $$;
revoke all on function public.djangui_sms_crediter_membre(uuid, uuid, int, text, numeric, text, uuid, text) from public, anon;
grant execute on function public.djangui_sms_crediter_membre(uuid, uuid, int, text, numeric, text, uuid, text) to authenticated;

-- ---------- 5. Envoi (appelé par api/send-sms.php) ----------
-- lignes : [{ numero, membre_id }] · categorie : operation | bienvenue | acces | rappel | autre
-- Renvoie le nom d'expéditeur, le mode, et pour chaque numéro : qui paie
-- ('membre' ou 'groupe'), ou la raison du refus (solde du membre épuisé).
-- Refuse tout si le stock du groupe ne suffit pas pour sa part.
create or replace function public.djangui_sms_preparer(gid uuid, categorie text, lignes jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare g record; l jsonb; mid uuid; solde_m int; besoin jsonb := '{}'::jsonb;
        payeurs jsonb := '{}'::jsonb; refus jsonb := '{}'::jsonb; nb_groupe int := 0;
begin
  if gid is null then raise exception 'Groupe manquant.'; end if;
  if not (public.djangui_est_admin(gid) or public.djangui_est_super_admin()) then
    raise exception 'Seul un administrateur du groupe peut envoyer des SMS.';
  end if;
  if jsonb_typeof(lignes) is distinct from 'array' or jsonb_array_length(lignes) < 1 or jsonb_array_length(lignes) > 500 then
    raise exception 'Nombre de destinataires invalide.';
  end if;
  select sms_credits, sms_bloquer_si_epuise, sms_sender_id, coalesce(sms_mode, 'groupe') as mode into g from groups where id = gid;
  if not found then raise exception 'Groupe introuvable.'; end if;

  for l in select value from jsonb_array_elements(lignes) loop
    mid := (select gm.id from group_members gm where gm.id = nullif(l->>'membre_id', '')::uuid and gm.group_id = gid);
    if g.mode = 'membre' and coalesce(categorie, 'operation') = 'operation' and mid is not null then
      -- Un même membre peut recevoir plusieurs SMS dans un envoi : on compte.
      besoin := jsonb_set(besoin, array[mid::text], to_jsonb(coalesce((besoin->>mid::text)::int, 0) + 1));
      select coalesce(c.solde, 0) into solde_m from sms_comptes_membres c where c.membre_id = mid;
      if coalesce(solde_m, 0) >= (besoin->>mid::text)::int then
        payeurs := payeurs || jsonb_build_object(l->>'numero', 'membre');
      else
        refus := refus || jsonb_build_object(l->>'numero', 'Solde SMS du membre épuisé');
      end if;
    else
      payeurs := payeurs || jsonb_build_object(l->>'numero', 'groupe');
      nb_groupe := nb_groupe + 1;
    end if;
  end loop;

  if nb_groupe > 0 and coalesce(g.sms_bloquer_si_epuise, true) and coalesce(g.sms_credits, 0) < nb_groupe then
    raise exception 'Crédits SMS insuffisants (% restant(s) pour % SMS).', coalesce(g.sms_credits, 0), nb_groupe;
  end if;
  return jsonb_build_object('sender_id', g.sms_sender_id, 'credits', g.sms_credits, 'mode', g.mode, 'payeurs', payeurs, 'refus', refus);
end $$;

-- Après un envoi réussi : débite le solde des membres et le stock du groupe.
-- lignes : [{ membre_id, payeur }]
create or replace function public.djangui_sms_debiter(gid uuid, lignes jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare l jsonb; nb_groupe int := 0;
begin
  if not (public.djangui_est_admin(gid) or public.djangui_est_super_admin()) then raise exception 'Non autorisé.'; end if;
  if jsonb_typeof(lignes) is distinct from 'array' then raise exception 'Lignes invalides.'; end if;
  for l in select value from jsonb_array_elements(lignes) loop
    if l->>'payeur' = 'membre' then
      update sms_comptes_membres set solde = greatest(solde - 1, 0), updated_at = now()
      where membre_id = nullif(l->>'membre_id', '')::uuid and group_id = gid;
    else
      nb_groupe := nb_groupe + 1;
    end if;
  end loop;
  if nb_groupe > 0 then
    perform public.decrementer_credits_sms(p_group_id := gid, p_quantite := nb_groupe);
  end if;
end $$;

revoke all on function public.djangui_sms_preparer(uuid, text, jsonb) from public, anon;
revoke all on function public.djangui_sms_debiter(uuid, jsonb) from public, anon;
grant execute on function public.djangui_sms_preparer(uuid, text, jsonb) to authenticated;
grant execute on function public.djangui_sms_debiter(uuid, jsonb) to authenticated;

-- ---------- 6. Historique : noter qui a payé ----------
create or replace function public.djangui_sms_journaliser(gid uuid, lignes jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare nb int; nom text;
begin
  if gid is null then raise exception 'Groupe manquant.'; end if;
  if not (public.djangui_est_admin(gid) or public.djangui_est_super_admin()) then
    raise exception 'Non autorisé.';
  end if;
  if jsonb_typeof(lignes) is distinct from 'array' or jsonb_array_length(lignes) > 500 then
    raise exception 'Lignes invalides.';
  end if;
  select nom_complet into nom from profiles where auth_user_id = auth.uid() limit 1;
  insert into sms_envois (group_id, membre_id, telephone, categorie, libelle, message, statut, raison, renvoi_de, envoye_par, envoye_par_nom, payeur)
  select gid,
         (select gm.id from group_members gm where gm.id = nullif(l->>'membre_id', '')::uuid and gm.group_id = gid),
         left(l->>'telephone', 30),
         case when l->>'categorie' in ('operation', 'bienvenue', 'acces', 'rappel', 'autre') then l->>'categorie' when l->>'categorie' is null then 'operation' else 'autre' end,
         left(l->>'libelle', 80),
         left(coalesce(l->>'message', ''), 1000),
         case when l->>'statut' in ('envoye', 'echec', 'non_envoye') then l->>'statut' else 'echec' end,
         left(l->>'raison', 300),
         (select e.id from sms_envois e where e.id = nullif(l->>'renvoi_de', '')::uuid and e.group_id = gid),
         auth.uid(), nom,
         case when l->>'payeur' in ('membre', 'groupe') then l->>'payeur' end
  from jsonb_array_elements(lignes) l;
  get diagnostics nb = row_count;
  delete from sms_envois where group_id = gid and created_at < now() - interval '12 months';
  return nb;
end $$;

notify pgrst, 'reload schema';

-- ---------- Vérification ----------
select 'tables' as controle, count(*) as nb from information_schema.tables
  where table_schema = 'public' and table_name in ('sms_comptes_membres', 'sms_mouvements_membres')
union all select 'fonctions', count(*) from pg_proc where proname in ('djangui_sms_crediter_membre', 'djangui_sms_preparer', 'djangui_sms_debiter')
union all select 'réglage sms_mode', count(*) from information_schema.columns where table_name = 'groups' and column_name = 'sms_mode';
