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
