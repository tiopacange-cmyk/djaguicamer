import { supabase } from "./supabaseClient";

// ============================================================
// POSTES DU BUREAU ET DROITS
// Pour chaque module, un niveau : aucun < lire < saisir < valider.
// « valider » comprend « saisir », qui comprend « lire ».
// Chaque groupe peut créer ses propres postes en plus des postes
// proposés, et ajuster les droits de chacun.
// ============================================================

export const NIVEAUX = [
  { cle: "aucun", libelle: "Pas d'accès", court: "—", rang: 0 },
  { cle: "lire", libelle: "Consulter", court: "lire", rang: 1 },
  { cle: "saisir", libelle: "Saisir", court: "saisir", rang: 2 },
  { cle: "valider", libelle: "Valider / tout", court: "valider", rang: 3 },
];
export const RANG = Object.fromEntries(NIVEAUX.map((n) => [n.cle, n.rang]));

// vue = écran du menu concerné (null : droit utilisé à l'intérieur d'un écran)
export const MODULES = [
  { cle: "seances", libelle: "Séances", aide: "Présences, compte rendu, amendes de séance", vue: "seances" },
  { cle: "tontine", libelle: "Tontine", aide: "Cotisations, cagnotte, enchères", vue: "tontine" },
  { cle: "banque", libelle: "Banque — cotisations", aide: "Épargnes, règles, versements", vue: "banque" },
  { cle: "credits", libelle: "Banque — crédits", aide: "Saisir = préparer un prêt (en attente) · Valider = l'accorder", vue: null },
  { cle: "caisse", libelle: "Caisse de séance", aide: "Comptage, sommes gardées, dettes", vue: "caisse" },
  { cle: "lectures", libelle: "Lectures", aide: "Saisir = faire une lecture · Valider = valider la saisie", vue: "lectures" },
  { cle: "assurance", libelle: "Assurance", aide: "Cotisations, événements", vue: "assurance" },
  { cle: "fonds", libelle: "Fonds", aide: "Versements aux fonds", vue: "fonds" },
  { cle: "depenses", libelle: "Dépenses et rafraîchissements", aide: "", vue: "depenses" },
  { cle: "depots", libelle: "Dépôt / Retrait externe", aide: "Comptes en banque", vue: "depots" },
  { cle: "bilan", libelle: "Bilan et rapports", aide: "Valider = exporter", vue: "bilan" },
  { cle: "annulations", libelle: "Annuler une erreur de saisie", aide: "Valider = annuler avec motif", vue: null },
  { cle: "clotures", libelle: "Clôture d'épargne / de cycle", aide: "Saisir = préparer le calcul · Valider = clôturer", vue: null },
  { cle: "membres", libelle: "Membres", aide: "Saisir = inviter, modifier · Valider = supprimer, mots de passe", vue: "membres" },
  { cle: "sms", libelle: "SMS et rappels", aide: "", vue: "sms" },
  { cle: "postes", libelle: "Postes et droits", aide: "Valider = attribuer les postes et changer les droits", vue: "postes" },
  { cle: "sms_renvoi", libelle: "Renvoyer les SMS d'opérations", aide: "Saisir ou plus = renvoyer un SMS depuis l'historique des envois", vue: null },
];

const d = (s) => {
  if (s.length !== MODULES.length) throw new Error(`Droits proposés : ${s.length} lettres pour ${MODULES.length} modules.`);
  return Object.fromEntries(MODULES.map((m, i) => [m.cle, { v: "valider", s: "saisir", l: "lire", "-": "aucun" }[s[i]]]));
};
// Ordre des lettres = ordre de MODULES :
//                                         séa ton ban cré cai lec ass fon dép dpt bil ann clô mem sms pos renvoi SMS
export const POSTES_PROPOSES = [
  { modele: "president", nom: "Président", ordre: 1, droits: d("vvvvvvvvvvvvvvvvv") },
  { modele: "vice_president", nom: "Vice-président", ordre: 2, droits: d("vvvvvvvvvvv--sv--") },
  { modele: "secretaire", nom: "Secrétaire général", ordre: 3, droits: d("vll-lssll-l--ss--") },
  { modele: "tresorier", nom: "Trésorier", ordre: 4, droits: d("lsssslsssslssls--") },
  { modele: "comptable", nom: "Comptable", ordre: 5, droits: d("llllllllslvslll--") },
  { modele: "commissaire", nom: "Commissaire aux comptes", ordre: 6, droits: d("lllllsllllvvvll-v") },
  { modele: "censeur", nom: "Censeur", ordre: 7, droits: d("sl--------l------") },
];

export const niveauDe = (droits, module) => RANG[droits?.[module] || "aucun"] || 0;
export const peut = (droits, module, niveau = "lire") => niveauDe(droits, module) >= RANG[niveau];
export const TOUS_LES_DROITS = Object.fromEntries(MODULES.map((m) => [m.cle, "valider"]));

// Droits effectifs d'un membre du bureau.
// Président, ou ancien administrateur sans poste : tous les droits.
// admins = { administrateurId, suppleantId } du groupe (null si pas encore nommé).
// Administrateur nommé : lui et son suppléant ont tous les droits et sont les
// SEULS à gérer les postes ; le Président et les autres postes ne peuvent plus
// dépasser « consulter » sur Postes et droits.
// Pas encore d'administrateur : ancien fonctionnement (Président et anciens
// comptes « accès complet » ont tout).
export function droitsEffectifs(monMembre, postes, admins = null) {
  if (!monMembre) return {};
  const poste = monMembre.poste_id ? postes.find((p) => p.id === monMembre.poste_id) : null;
  if (admins?.administrateurId) {
    if (monMembre.id === admins.administrateurId || monMembre.id === admins.suppleantId) return TOUS_LES_DROITS;
    const base = monMembre.is_president ? TOUS_LES_DROITS : (poste ? poste.droits : {});
    return RANG[base.postes] > RANG.lire ? { ...base, postes: "lire" } : base;
  }
  if (monMembre.is_president) return TOUS_LES_DROITS;
  if (!monMembre.poste_id) return monMembre.is_admin ? TOUS_LES_DROITS : {};
  return poste ? poste.droits : {};
}

// ---------- Administrateur du groupe (+ suppléant) ----------
// Renvoie null si la base n'a pas encore les colonnes (script SQL pas lancé).
export async function fetchAdministrateurs(groupId) {
  const { data, error } = await supabase.from("groups").select("administrateur_id, suppleant_id").eq("id", groupId).maybeSingle();
  if (error) { console.warn("Administrateur du groupe indisponible", error.message); return null; }
  return { administrateurId: data?.administrateur_id || null, suppleantId: data?.suppleant_id || null };
}

export async function transfererAdministrateur(groupId, nouveauMembreId) {
  const { error } = await supabase.rpc("djangui_transferer_administrateur", { gid: groupId, nouveau: nouveauMembreId });
  if (error) throw error;
}

export async function definirSuppleant(groupId, membreId) {
  const { error } = await supabase.rpc("djangui_definir_suppleant", { gid: groupId, suppleant: membreId || null });
  if (error) throw error;
}

// Super Admin : administrateur et suppléant de chaque groupe, avec leurs noms.
// { [groupId]: { administrateurId, suppleantId, administrateurNom, suppleantNom } }
// Renvoie {} si la base n'a pas encore les colonnes (script SQL pas lancé).
export async function fetchAdministrateursTousGroupes() {
  const { data, error } = await supabase.from("groups").select("id, administrateur_id, suppleant_id");
  if (error) { console.warn("Administrateurs des groupes indisponibles", error.message); return {}; }
  const ids = [...new Set(data.flatMap((g) => [g.administrateur_id, g.suppleant_id]).filter(Boolean))];
  let noms = {};
  if (ids.length) {
    const { data: mb } = await supabase.from("group_members").select("id, profile:profiles ( nom_complet )").in("id", ids);
    noms = Object.fromEntries((mb || []).map((m) => [m.id, m.profile?.nom_complet || "—"]));
  }
  return Object.fromEntries(data.map((g) => [g.id, {
    administrateurId: g.administrateur_id || null, suppleantId: g.suppleant_id || null,
    administrateurNom: noms[g.administrateur_id] || null, suppleantNom: noms[g.suppleant_id] || null,
  }]));
}

// Super Admin : nomme l'administrateur et le suppléant décidés par l'assemblée.
export async function nommerAdministrateurs(groupId, { administrateurId, suppleantId, motif }) {
  const { error } = await supabase.rpc("djangui_nommer_administrateurs", { gid: groupId, admin: administrateurId, suppleant: suppleantId || null, motif: motif || null });
  if (error) throw error;
}

const versPoste = (p) => ({ id: p.id, nom: p.nom, droits: { ...Object.fromEntries(MODULES.map((m) => [m.cle, "aucun"])), ...(p.droits || {}) }, ordre: p.ordre ?? 100, modele: p.modele || null, description: p.description || "" });

// Postes du groupe. La première fois, crée les postes proposés ; les
// anciens postes sans droits reçoivent ceux du poste proposé de même nom.
export async function fetchPostes(groupId, { creerSiVide = false } = {}) {
  const { data, error } = await supabase.from("postes_bureau").select("*").eq("group_id", groupId).order("ordre", { ascending: true }).order("nom", { ascending: true });
  if (error) throw error;
  let postes = data || [];
  if (creerSiVide) {
    const manquants = POSTES_PROPOSES.filter((pp) => !postes.some((p) => p.modele === pp.modele || p.nom.toLowerCase() === pp.nom.toLowerCase()));
    const sansDroits = postes.filter((p) => !p.droits || Object.keys(p.droits).length === 0);
    if (postes.length === 0 && manquants.length) {
      const { error: e1 } = await supabase.from("postes_bureau").insert(manquants.map((pp) => ({ group_id: groupId, nom: pp.nom, droits: pp.droits, ordre: pp.ordre, modele: pp.modele })));
      if (e1) throw e1;
    }
    for (const p of sansDroits) {
      const pp = POSTES_PROPOSES.find((x) => x.nom.toLowerCase() === p.nom.toLowerCase());
      const { error: e2 } = await supabase.from("postes_bureau").update({ droits: pp ? pp.droits : Object.fromEntries(MODULES.map((m) => [m.cle, "lire"])), ordre: pp ? pp.ordre : 50, modele: pp ? pp.modele : null }).eq("id", p.id);
      if (e2) throw e2;
    }
    if ((postes.length === 0 && manquants.length) || sansDroits.length) return fetchPostes(groupId);
  }
  return postes.map(versPoste);
}

export async function creerPoste(groupId, { nom, droits, description }) {
  const { data, error } = await supabase.from("postes_bureau").insert({ group_id: groupId, nom: nom.trim(), droits, ordre: 50, description: description || null }).select().single();
  if (error) throw error;
  return versPoste(data);
}

export async function modifierPoste(id, { nom, droits, description }) {
  const champs = {};
  if (nom !== undefined) champs.nom = nom.trim();
  if (droits !== undefined) champs.droits = droits;
  if (description !== undefined) champs.description = description || null;
  const { error } = await supabase.from("postes_bureau").update(champs).eq("id", id);
  if (error) throw error;
}

export async function supprimerPoste(id) {
  const { error } = await supabase.from("postes_bureau").delete().eq("id", id);
  if (error) throw error;
}

// Attribue (ou retire, posteId = null) un poste à un membre. L'accès à
// l'espace bureau suit le poste.
export async function attribuerPoste(groupMemberId, posteId) {
  const { error } = await supabase.rpc("djangui_attribuer_poste", { membre: groupMemberId, poste: posteId || null });
  if (error) {
    if (/djangui_attribuer_poste/.test(error.message || "") && /(not find|does not exist|n'existe)/i.test(error.message || "")) {
      throw new Error("La base n'est pas à jour : exécute le script 2026-11-postes-bureau.sql dans Supabase.");
    }
    throw new Error(error.message);
  }
}
