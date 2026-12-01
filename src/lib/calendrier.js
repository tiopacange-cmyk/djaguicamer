import { supabase } from "./supabaseClient";

// ============================================================
// CALENDRIER DES SÉANCES ET RAPPELS AUTOMATIQUES
// Les rappels partent tout seuls (script api/rappels-seances.php lancé
// par la tâche Cron) : 1 SMS pris sur le solde de chaque membre.
// ============================================================

export const JOURS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
export const RANGS = [{ v: 1, l: "1er" }, { v: 2, l: "2e" }, { v: 3, l: "3e" }, { v: 4, l: "4e" }, { v: -1, l: "dernier" }];
export const MODELE1 = "Bonjour {prenom}, {groupe} : séance du {jour} {date} à {heure} {lieu}. Préparez vos cotisations.\nby 3TSOLUTION";
export const MODELE2 = "Bonjour {prenom}, {groupe} : séance aujourd'hui à {heure} {lieu}. Soyez à l'heure.\nby 3TSOLUTION";

const DEFAUT = {
  actif: false, rythme: { type: "mensuel", jour: 0, rangs: [-1] }, heure: "15:00", lieu: "",
  rappel1_actif: true, rappel1_jours: 2, rappel1_heure: "18:00", rappel2_actif: true, rappel2_heure: "07:00",
  modele1: MODELE1, modele2: MODELE2,
};

// null si la base n'est pas à jour (script 2026-12-rappels-seances.sql pas lancé).
export async function fetchCalendrier(groupId) {
  const { data, error } = await supabase.from("seances_calendrier").select("*").eq("group_id", groupId).maybeSingle();
  if (error) { console.warn("Calendrier indisponible", error.message); return null; }
  return { ...DEFAUT, ...(data || {}), lieu: data?.lieu || "" };
}

export async function enregistrerCalendrier(groupId, reglages) {
  const { data, error } = await supabase.rpc("djangui_calendrier_enregistrer", { gid: groupId, reglages });
  if (error) throw new Error(error.message);
  return data; // nombre de séances créées
}

export async function fetchRappelsSeances(groupId) {
  const { data, error } = await supabase.from("seance_rappels").select("*").eq("group_id", groupId);
  if (error) return [];
  return data || [];
}

export async function modifierSeance(seanceId, { date, heure, lieu }) {
  const { data, error } = await supabase.from("seances").update({ date_seance: date, heure: heure || null, lieu: lieu || null }).eq("id", seanceId).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("Séance non modifiée : droits insuffisants.");
}

export async function annulerSeance(seanceId) {
  const { data, error } = await supabase.from("seances").update({ statut: "annulée" }).eq("id", seanceId).select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("Séance non annulée : droits insuffisants.");
}

// ---------- Même calcul que la base (aperçu à l'écran) ----------
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export function prochainesDates(rythme, nb = 4, depuis = new Date()) {
  const debut = new Date(depuis.getFullYear(), depuis.getMonth(), depuis.getDate());
  const fin = new Date(debut); fin.setDate(fin.getDate() + 120);
  const jour = Number(rythme?.jour ?? 0);
  const res = [];
  if (rythme?.type === "hebdo" || rythme?.type === "quinzaine") {
    let d = rythme.type === "quinzaine" && rythme.depuis ? new Date(`${rythme.depuis}T12:00:00`) : new Date(debut);
    d.setDate(d.getDate() + ((jour - d.getDay() + 7) % 7));
    const pas = rythme.type === "hebdo" ? 7 : 14;
    while (d < debut) d.setDate(d.getDate() + pas);
    while (d <= fin && res.length < nb) { res.push(iso(d)); d = new Date(d); d.setDate(d.getDate() + pas); }
  } else if (rythme?.type === "mensuel") {
    for (let m = new Date(debut.getFullYear(), debut.getMonth(), 1); m <= fin && res.length < nb; m = new Date(m.getFullYear(), m.getMonth() + 1, 1)) {
      const premier = new Date(m); premier.setDate(1 + ((jour - m.getDay() + 7) % 7));
      const dernier = new Date(m.getFullYear(), m.getMonth() + 1, 0); dernier.setDate(dernier.getDate() - ((dernier.getDay() - jour + 7) % 7));
      const dates = (rythme.rangs || [-1]).map((r) => { if (r === -1) return dernier; const d = new Date(premier); d.setDate(premier.getDate() + (r - 1) * 7); return d; })
        .filter((d) => d.getMonth() === m.getMonth() && d >= debut).sort((a, b) => a - b);
      for (const d of dates) if (res.length < nb && !res.includes(iso(d))) res.push(iso(d));
    }
  }
  return res;
}

// Texte du rappel (mêmes règles que le serveur) : un seul SMS de 160 caractères.
const heureCourte = (h) => { const m = /^(\d{2}):(\d{2})$/.exec(h || ""); return m ? `${Number(m[1])}h${m[2] === "00" ? "" : m[2]}` : (h || ""); };
function composer(modele, { groupe, date, heure, lieu, nom }) {
  const d = new Date(`${date}T12:00:00`);
  const t = modele
    .replaceAll("{prenom}", (nom || "").trim().split(/\s+/)[0] || "").replaceAll("{nom}", (nom || "").trim())
    .replaceAll("{groupe}", groupe || "").replaceAll("{jour}", JOURS[d.getDay()] || "")
    .replaceAll("{date}", `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`)
    .replaceAll("{heure}", heureCourte(heure)).replaceAll("{lieu}", lieu || "");
  return t.replace(/ {2,}/g, " ").replace(/ +([.,!])/g, "$1").trim();
}
export function messageRappel(modele, infos) {
  let lieu = (infos.lieu || "").trim();
  let t = composer(modele, { ...infos, lieu });
  while (t.length > 160 && lieu.length > 0) { lieu = lieu.length > 12 ? lieu.slice(0, -6).trimEnd() : ""; t = composer(modele, { ...infos, lieu }); }
  return t.length > 160 ? t.slice(0, 160) : t;
}
// Caractères qui font passer le SMS de 160 à 70 caractères (hors alphabet GSM).
export const caracteresInterdits = (t) => [...new Set([...t].filter((c) => !/[A-Za-z0-9 \n@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà]/.test(c)))];
