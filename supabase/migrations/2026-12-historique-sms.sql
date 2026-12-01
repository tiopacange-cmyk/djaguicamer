-- ============================================================
-- DJANGUI CMR — Historique des SMS (et renvoi)
-- À exécuter UNE FOIS dans Supabase → SQL Editor, AVANT de déposer la
-- nouvelle version du site. Peut être relancé. Ne supprime rien
-- (sauf les lignes d'historique de plus de 12 mois).
--
-- • Chaque SMS est noté : envoyé, ou non parti avec la raison (crédit
--   épuisé, pas de numéro, numéro invalide, erreur de l'opérateur…).
-- • Écrit seulement par le serveur (fonction djangui_sms_journaliser),
--   jamais modifiable depuis l'application.
-- • Visible par le bureau du groupe (et le Super Admin).
-- • Nouveau droit « Renvoyer les SMS d'opérations » : donné au poste
--   Commissaire aux comptes (et au Président).
-- ============================================================

-- ---------- 1. Table ----------
create table if not exists public.sms_envois (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  membre_id uuid references public.group_members(id) on delete set null,
  telephone text,
  categorie text not null default 'operation' check (categorie in ('operation', 'bienvenue', 'acces', 'rappel', 'autre')),
  libelle text,
  message text not null,
  statut text not null check (statut in ('envoye', 'echec', 'non_envoye')),
  raison text,
  renvoi_de uuid,
  envoye_par uuid,
  envoye_par_nom text,
  created_at timestamptz not null default now()
);
create index if not exists sms_envois_groupe_date on public.sms_envois (group_id, created_at desc);
create index if not exists sms_envois_membre on public.sms_envois (membre_id);

alter table public.sms_envois enable row level security;
drop policy if exists djangui_sms_envois_lecture on public.sms_envois;
create policy djangui_sms_envois_lecture on public.sms_envois for select to authenticated
  using (public.djangui_est_admin(group_id) or public.djangui_est_super_admin());
-- Aucune politique d'écriture : seule la fonction ci-dessous écrit.
revoke insert, update, delete on public.sms_envois from anon, authenticated;

-- ---------- 2. Écriture (serveur SMS, ou navigateur pour « pas de numéro ») ----------
-- lignes : [{ membre_id, telephone, categorie, libelle, message, statut, raison, renvoi_de }]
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
  insert into sms_envois (group_id, membre_id, telephone, categorie, libelle, message, statut, raison, renvoi_de, envoye_par, envoye_par_nom)
  select gid,
         -- un membre d'un autre groupe n'est jamais rattaché
         (select gm.id from group_members gm where gm.id = nullif(l->>'membre_id', '')::uuid and gm.group_id = gid),
         left(l->>'telephone', 30),
         case when l->>'categorie' in ('operation', 'bienvenue', 'acces', 'rappel', 'autre') then l->>'categorie' when l->>'categorie' is null then 'operation' else 'autre' end,
         left(l->>'libelle', 80),
         left(coalesce(l->>'message', ''), 1000),
         case when l->>'statut' in ('envoye', 'echec', 'non_envoye') then l->>'statut' else 'echec' end,
         left(l->>'raison', 300),
         (select e.id from sms_envois e where e.id = nullif(l->>'renvoi_de', '')::uuid and e.group_id = gid),
         auth.uid(), nom
  from jsonb_array_elements(lignes) l;
  get diagnostics nb = row_count;
  -- Historique gardé 12 mois.
  delete from sms_envois where group_id = gid and created_at < now() - interval '12 months';
  return nb;
end $$;
revoke all on function public.djangui_sms_journaliser(uuid, jsonb) from public, anon;
grant execute on function public.djangui_sms_journaliser(uuid, jsonb) to authenticated;

-- ---------- 3. Droit « Renvoyer les SMS d'opérations » ----------
-- Donné aux postes Commissaire aux comptes et Président déjà créés ;
-- les autres postes ne l'ont pas (réglable dans Postes et droits).
update public.postes_bureau
set droits = droits || jsonb_build_object('sms_renvoi',
  case when modele in ('commissaire', 'president') or nom ilike '%commissaire%' or nom ilike 'pr_sident%' then 'valider' else 'aucun' end)
where not (droits ? 'sms_renvoi');

notify pgrst, 'reload schema';

-- ---------- Vérification ----------
select 'table' as controle, count(*) as nb from information_schema.tables where table_schema = 'public' and table_name = 'sms_envois'
union all select 'fonction', count(*) from pg_proc where proname = 'djangui_sms_journaliser'
union all select 'postes avec le droit de renvoi', count(*) from public.postes_bureau where droits ->> 'sms_renvoi' = 'valider';
