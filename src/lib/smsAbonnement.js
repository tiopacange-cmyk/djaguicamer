import { supabase } from "./supabaseClient";

// ============================================================
// CONFIGURATION (tarif fixé par l'admin du groupe)
// ============================================================

export async function fetchConfigAbonnementSms(groupId) {
  const { data, error } = await supabase
    .from("groups")
    .select("sms_abonnement_prix_mensuel, sms_abonnement_credits")
    .eq("id", groupId)
    .single();
  if (error) throw error;
  return { prixMensuel: data.sms_abonnement_prix_mensuel || 0, credits: data.sms_abonnement_credits || 0 };
}

export async function definirConfigAbonnementSms(groupId, prixMensuel, credits) {
  const { data, error } = await supabase
    .from("groups")
    .update({ sms_abonnement_prix_mensuel: prixMensuel, sms_abonnement_credits: credits })
    .eq("id", groupId)
    .select("id");
  if (error) throw error;
  if (!data?.length) throw new Error("Tarif non enregistré : la base refuse la modification (script 2026-12-solde-sms-membres.sql pas lancé ?).");
}

// ============================================================
// CHOIX D'ABONNEMENT DU MEMBRE (opt-in)
// ============================================================

export async function fetchMonAbonnementSms(membreId) {
  const { data, error } = await supabase
    .from("sms_abonnements_membres")
    .select("actif")
    .eq("membre_id", membreId)
    .maybeSingle();
  if (error) throw error;
  return data?.actif || false;
}

export async function toggleAbonnementSms(membreId, actif) {
  const { error } = await supabase
    .from("sms_abonnements_membres")
    .upsert({ membre_id: membreId, actif }, { onConflict: "membre_id" });
  if (error) throw error;
}

// Liste tous les membres du groupe abonnés (actif = true)
export async function fetchAbonnesSms(groupId) {
  const { data, error } = await supabase
    .from("sms_abonnements_membres")
    .select("membre_id, actif, membre:group_members!inner(group_id)")
    .eq("actif", true)
    .eq("membre.group_id", groupId);
  if (error) throw error;
  return data.map((a) => a.membre_id);
}

// ============================================================
// PRÉLÈVEMENTS MENSUELS
// ============================================================

// Liste les membres déjà prélevés pour un mois donné (format "YYYY-MM")
export async function fetchDejaPreleves(groupId, mois) {
  const { data, error } = await supabase
    .from("sms_prelevements")
    .select("membre_id")
    .eq("group_id", groupId)
    .eq("mois", mois);
  if (error) throw error;
  return data.map((p) => p.membre_id);
}

const BASE_PAS_A_JOUR = "La base n'est pas à jour : lance le script 2026-12-solde-sms-membres.sql dans Supabase.";
const fonctionAbsente = (e) => e?.code === "PGRST202" || /could not find the function/i.test(e?.message || "");

// Crédite le solde SMS d'un membre, en une seule opération dans la base :
// stock du groupe -nb, solde du membre +nb, caisse SMS +montant (et retrait
// de l'épargne si payé par l'épargne). motif : abonnement | recharge | offert
export async function crediterMembreSms(groupId, membreId, { nb, motif, montant = 0, modePaiement = "espèces", epargneId = null, mois = null }) {
  const { data, error } = await supabase.rpc("djangui_sms_crediter_membre", {
    gid: groupId, membre: membreId, nb, motif, montant, mode_paiement: modePaiement, epargne: epargneId || null, mois,
  });
  if (error) throw fonctionAbsente(error) ? new Error(BASE_PAS_A_JOUR) : new Error(error.message);
  return data; // nouveau solde du membre
}

// Prélèvement de l'abonnement du mois : le membre reçoit ses SMS sur son
// solde (le stock du groupe baisse d'autant), l'argent entre dans la caisse SMS.
export async function effectuerPrelevementSms(groupId, membreId, mois, montant, credits, modePaiement, epargneId) {
  if (modePaiement === "déduit banque" && !epargneId) throw new Error("Choisis l'épargne à débiter.");
  return crediterMembreSms(groupId, membreId, { nb: credits, motif: "abonnement", montant, modePaiement, epargneId, mois });
}

// Soldes SMS des membres : { membreId: solde }. null si la base n'est pas à jour.
export async function fetchSoldesSmsMembres(groupId) {
  const { data, error } = await supabase.from("sms_comptes_membres").select("membre_id, solde").eq("group_id", groupId);
  if (error) { console.warn("Soldes SMS indisponibles", error.message); return null; }
  return Object.fromEntries((data || []).map((c) => [c.membre_id, c.solde]));
}

export async function fetchMouvementsSmsMembres(groupId, { membreId, limite = 30 } = {}) {
  let q = supabase.from("sms_mouvements_membres").select("id, membre_id, delta, motif, mois, montant, mode_paiement, solde_apres, par_nom, created_at")
    .eq("group_id", groupId).order("created_at", { ascending: false }).limit(limite);
  if (membreId) q = q.eq("membre_id", membreId);
  const { data, error } = await q;
  if (error) { console.warn("Mouvements SMS indisponibles", error.message); return []; }
  return data || [];
}

// « groupe » (par défaut) ou « membre » : qui paie les SMS d'opérations.
export async function fetchModeSms(groupId) {
  const { data, error } = await supabase.from("groups").select("sms_mode").eq("id", groupId).maybeSingle();
  if (error) return null; // base pas à jour
  return data?.sms_mode || "groupe";
}

export async function definirModeSms(groupId, mode) {
  const { data, error } = await supabase.from("groups").update({ sms_mode: mode }).eq("id", groupId).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("Réglage non enregistré : droits insuffisants.");
}

// Mon solde SMS (espace membre). null si la base n'est pas à jour.
export async function fetchMonSoldeSms(membreId) {
  const { data, error } = await supabase.from("sms_comptes_membres").select("solde").eq("membre_id", membreId).maybeSingle();
  if (error) return null;
  return data?.solde || 0;
}

export async function fetchCaisseSms(groupId) {
  const { data, error } = await supabase.from("caisse_sms").select("solde").eq("group_id", groupId).maybeSingle();
  if (error) throw error;
  return data?.solde || 0;
}
