import { supabase } from "./supabaseClient";

// ============================================================
// ENVOI ET HISTORIQUE DES SMS
// L'envoi passe par le script PHP api/send-sms.php de l'hébergement
// (la clé API ne transite jamais par le navigateur). Le serveur vérifie
// le droit d'envoi et le crédit, envoie, puis note chaque SMS dans
// l'historique (table sms_envois) : envoyé, ou non parti avec la raison.
// Ne bloque jamais l'action principale : aucune exception n'est levée.
// ============================================================

export const CATEGORIES_SMS = {
  operation: "Opération",
  bienvenue: "Bienvenue",
  acces: "Accès",
  rappel: "Rappel",
  autre: "Autre",
};

export const RAISON_PAS_DE_NUMERO = "Pas de numéro enregistré";

// Écrit des lignes dans l'historique depuis le navigateur (cas où le
// serveur n'a rien pu noter : pas de numéro, erreur réseau, ancien script).
async function journaliser(groupId, lignes) {
  if (!groupId || !lignes.length) return;
  const { error } = await supabase.rpc("djangui_sms_journaliser", { gid: groupId, lignes });
  if (error) console.warn("Historique SMS indisponible", error.message);
}

const ligneJournal = (d, { message, categorie, libelle, renvoiDe }, statut, raison) => ({
  membre_id: d.membreId || null, telephone: d.telephone ? String(d.telephone) : null,
  categorie, libelle: libelle || null, message, statut, raison: raison || null, renvoi_de: renvoiDe || null,
});

// destinataires : [{ telephone, membreId }] (ou numeros : ["6..."], ancien format)
// categorie : operation | bienvenue | acces | rappel | autre
// libelle : type d'opération affiché dans l'historique (ex. « Versement fonds »)
// messageJournal : texte noté dans l'historique s'il diffère (mot de passe masqué)
// renvoiDe : id de l'envoi d'origine quand c'est un renvoi
export async function envoyerSMS({ message, numeros, destinataires, groupId, categorie = "operation", libelle = "", messageJournal, renvoiDe }) {
  const tous = (destinataires || (Array.isArray(numeros) ? numeros : [numeros]).map((telephone) => ({ telephone, membreId: null })))
    .map((d) => ({ telephone: d.telephone ? d.telephone.toString().trim() : "", membreId: d.membreId || null }));
  if (!groupId) return { success: false, error: "Groupe manquant pour l'envoi du SMS." };
  const infos = { message: messageJournal || message, categorie, libelle, renvoiDe };

  // Membres sans numéro : rien à envoyer, mais c'est noté (« Pas de numéro »).
  const sansNumero = tous.filter((d) => !d.telephone && d.membreId);
  if (sansNumero.length) journaliser(groupId, sansNumero.map((d) => ligneJournal(d, infos, "echec", RAISON_PAS_DE_NUMERO)));
  const valides = tous.filter((d) => d.telephone);
  if (valides.length === 0) return { success: false, error: sansNumero.length ? RAISON_PAS_DE_NUMERO : "Aucun numéro valide." };

  try {
    const { data: session } = await supabase.auth.getSession();
    const jeton = session?.session?.access_token;
    const res = await fetch(import.meta.env.VITE_SMS_ENDPOINT || "/api/send-sms.php", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(jeton ? { Authorization: `Bearer ${jeton}` } : {}) },
      body: JSON.stringify({
        message, msisdn: valides.map((d) => d.telephone), groupId,
        journal: { categorie, libelle, message: messageJournal || null, renvoiDe: renvoiDe || null, destinataires: valides },
      }),
    });
    const data = await res.json().catch(() => ({ error: `Réponse invalide du serveur SMS (${res.status}).` }));
    // Ancien script PHP (sans historique) : le navigateur note lui-même le résultat.
    if (!data.journalise) {
      journaliser(groupId, valides.map((d) => ligneJournal(d, infos, res.ok ? "envoye" : "echec", res.ok ? null : data.error)));
    }
    if (!res.ok) {
      console.error("Erreur d'envoi SMS", data);
      return { success: false, error: data.error };
    }
    return { success: true, data };
  } catch (e) {
    console.error("Erreur réseau lors de l'envoi du SMS", e);
    journaliser(groupId, valides.map((d) => ligneJournal(d, infos, "echec", "Erreur réseau (connexion internet)")));
    return { success: false, error: e.message };
  }
}

// ---------- Historique ----------
const versEnvoi = (r) => ({
  id: r.id, date: r.created_at, membreId: r.membre_id, membreNom: r.membre?.profile?.nom_complet || null,
  telephone: r.telephone || "", categorie: r.categorie, libelle: r.libelle || CATEGORIES_SMS[r.categorie] || "SMS",
  message: r.message || "", statut: r.statut, raison: r.raison || "", renvoiDe: r.renvoi_de, envoyePar: r.envoye_par_nom || "",
});

// Renvoie null si la table n'existe pas encore (script SQL pas lancé).
export async function fetchHistoriqueEnvois(groupId, { depuis, jusqua } = {}) {
  let q = supabase.from("sms_envois")
    .select("id, created_at, membre_id, telephone, categorie, libelle, message, statut, raison, renvoi_de, envoye_par_nom, membre:group_members ( profile:profiles ( nom_complet ) )")
    .eq("group_id", groupId).order("created_at", { ascending: false }).limit(2000);
  if (depuis) q = q.gte("created_at", depuis);
  if (jusqua) q = q.lt("created_at", jusqua);
  const { data, error } = await q;
  if (error) { console.warn("Historique des SMS indisponible", error.message); return null; }
  return (data || []).map(versEnvoi);
}

// SMS « non partis » encore à régler : pour chaque SMS d'origine (et ses
// renvois), seulement le dernier essai, et seulement s'il a échoué.
// Les SMS de bienvenue / d'accès se règlent par « Renvoyer ses accès ».
export function envoisNonRegles(envois) {
  const vus = new Set();
  const resultat = [];
  for (const e of envois) { // du plus récent au plus ancien
    const racine = e.renvoiDe || e.id;
    if (vus.has(racine)) continue;
    vus.add(racine);
    if (e.statut === "echec") resultat.push(e);
  }
  return resultat;
}

export const estCreditEpuise = (raison) => /cr[ée]dit/i.test(raison || "");

// Le même message a-t-il déjà été envoyé à ce membre dans les dernières 24 h ?
export function dejaEnvoyeRecemment(envois, envoi) {
  const limite = Date.now() - 24 * 3600 * 1000;
  return envois.some((e) => e.id !== envoi.id && e.statut === "envoye" && e.message === envoi.message
    && (e.membreId ? e.membreId === envoi.membreId : e.telephone === envoi.telephone) && new Date(e.date).getTime() > limite);
}

// Renvoie un SMS de l'historique (même texte, même destinataire).
export function renvoyerEnvoi(groupId, envoi, telephone) {
  return envoyerSMS({
    message: envoi.message, destinataires: [{ telephone: telephone ?? envoi.telephone, membreId: envoi.membreId }],
    groupId, categorie: envoi.categorie, libelle: envoi.libelle, renvoiDe: envoi.renvoiDe || envoi.id,
  });
}
