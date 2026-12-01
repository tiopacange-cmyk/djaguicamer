import { supabase } from "./supabaseClient";

// ============================================================
// JOURNAL D'ACTIVITÉ DU GROUPE
// Écrit par la base elle-même (déclencheurs) : ni modifiable, ni effaçable.
// Lisible par l'administrateur, son suppléant, le Président et le Super Admin.
// ============================================================

// Renvoie null si la base n'est pas à jour (script pas lancé) ou si
// la personne n'a pas le droit de le lire.
export async function fetchJournal(groupId, { depuis, jusqua } = {}) {
  let q = supabase.from("journal_activite").select("*").eq("group_id", groupId)
    .order("created_at", { ascending: false }).limit(3000);
  if (depuis) q = q.gte("created_at", depuis);
  if (jusqua) q = q.lt("created_at", jusqua);
  const { data, error } = await q;
  if (error) { console.warn("Journal indisponible", error.message); return null; }
  return data || [];
}

// Note ce que la base ne voit pas seule (connexion, mot de passe réinitialisé…).
// Ne bloque jamais : une erreur est seulement signalée en console.
export function noterJournal(groupId, categorie, action, resume = "", sensible = false) {
  if (!groupId) return;
  supabase.rpc("djangui_journal_noter", { gid: groupId, categorie, action, resume, sensible })
    .then(({ error }) => { if (error) console.warn("Journal : note impossible", error.message); });
}

// Appareil, pour les connexions (ex. « Téléphone Android », « Ordinateur Windows »).
export function appareilActuel() {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  if (/android/i.test(ua)) return "Téléphone Android";
  if (/iphone|ipad/i.test(ua)) return "iPhone / iPad";
  if (/windows/i.test(ua)) return "Ordinateur Windows";
  if (/mac os/i.test(ua)) return "Mac";
  if (/linux/i.test(ua)) return "Ordinateur Linux";
  return "Appareil inconnu";
}

// ---------- Accès au Log (activé par le Super Admin) ----------
// true / false ; true si la base n'a pas encore le réglage (ancien fonctionnement).
export async function fetchLogActif(groupId) {
  const { data, error } = await supabase.from("groups").select("log_actif").eq("id", groupId).maybeSingle();
  if (error) return true;
  return data?.log_actif !== false;
}

// Super Admin : { groupId: true/false } ; {} si la base n'a pas le réglage.
export async function fetchLogsGroupes() {
  const { data, error } = await supabase.from("groups").select("id, log_actif");
  if (error) return {};
  return Object.fromEntries((data || []).map((g) => [g.id, !!g.log_actif]));
}

export async function definirLog(groupId, actif) {
  const { error } = await supabase.rpc("djangui_definir_log", { gid: groupId, actif });
  if (error) throw new Error(error.message);
}
