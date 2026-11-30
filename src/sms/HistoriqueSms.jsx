import React, { useEffect, useMemo, useState } from "react";
import { RotateCw, Search, KeyRound, Phone } from "lucide-react";
import { fetchHistoriqueEnvois, envoisNonRegles, estCreditEpuise, dejaEnvoyeRecemment, renvoyerEnvoi, RAISON_PAS_DE_NUMERO } from "../lib/sms";
import { useConfirmation } from "../ui/Confirmation";
import { Pastille, Message, Choix } from "../banque/communs";

// ============================================================
// SMS › HISTORIQUE DES ENVOIS
// Tous les SMS du groupe avec leur résultat. Les SMS non partis peuvent
// être renvoyés (droit « Renvoyer les SMS d'opérations », Commissaire aux
// comptes par défaut). Les SMS de bienvenue / d'accès contiennent un mot
// de passe : on ne les renvoie pas tels quels, on renvoie les accès
// (nouveau mot de passe provisoire), ce qui est réservé au Président.
// ============================================================

const fmtDate = (iso) => {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const moisDe = (iso) => iso.slice(0, 7);
const libelleMois = (m) => new Date(`${m}-01T12:00:00`).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
const estAcces = (e) => e.categorie === "bienvenue" || e.categorie === "acces";

function raisonCourte(e) {
  if (e.statut === "non_envoye") return e.raison || "Non envoyé";
  if (estCreditEpuise(e.raison)) return "Crédit SMS épuisé";
  return e.raison || "Raison inconnue";
}

export default function HistoriqueSms({ groupId, nomGroupe, smsSolde, membres, peutRenvoyer, peutRenvoyerAcces, onRenvoyerAcces, onCorrigerNumero, onSoldeChange }) {
  const { executer, confirmer, succes, echec } = useConfirmation();
  const [envois, setEnvois] = useState(undefined); // undefined : chargement · null : base pas à jour
  const [filtre, setFiltre] = useState("tous");
  const [mois, setMois] = useState(() => new Date().toISOString().slice(0, 7));
  const [recherche, setRecherche] = useState("");
  const [enCours, setEnCours] = useState(false);

  const recharger = async () => setEnvois(await fetchHistoriqueEnvois(groupId));
  useEffect(() => { recharger(); }, [groupId]);

  const membreDe = (id) => membres.find((m) => m.id === id);
  const nonRegles = useMemo(() => envoisNonRegles(envois || []), [envois]);
  const aRenvoyer = nonRegles.filter((e) => !estAcces(e) && estCreditEpuise(e.raison));
  const moisDispo = useMemo(() => {
    const s = new Set((envois || []).map((e) => moisDe(e.date)));
    s.add(new Date().toISOString().slice(0, 7));
    return [...s].sort().reverse();
  }, [envois]);

  if (envois === undefined) return <div className="adm-vide">Chargement de l'historique…</div>;
  if (envois === null) {
    return <Message ton="info">L'historique des SMS n'est pas encore installé : lance le script 2026-12-historique-sms.sql dans Supabase.</Message>;
  }

  const duMois = envois.filter((e) => moisDe(e.date) === mois);
  const idsNonRegles = new Set(nonRegles.map((e) => e.id));
  const q = recherche.trim().toLowerCase();
  const liste = duMois
    .filter((e) => filtre === "tous" || (filtre === "nonpartis" ? idsNonRegles.has(e.id) : e.statut === "envoye"))
    .filter((e) => !q || (e.membreNom || "").toLowerCase().includes(q) || e.telephone.includes(q) || (e.libelle || "").toLowerCase().includes(q));

  const nbEnvoyes = duMois.filter((e) => e.statut === "envoye").length;

  // ---------- Renvoi d'un SMS ----------
  const renvoyer = async (e) => {
    const membre = membreDe(e.membreId);
    const telephone = membre?.telephone || e.telephone;
    const doublon = dejaEnvoyeRecemment(envois, e);
    const res = await executer({
      titre: "Renvoyer ce SMS ?",
      lignes: [
        ["Membre", `${e.membreNom || "—"} — ${telephone || "aucun numéro"}`],
        ["Opération", `${e.libelle} du ${fmtDate(e.date)}`],
        ["Envoi précédent", e.statut === "envoye" ? "Envoyé" : `Non parti — ${raisonCourte(e)}`],
        ["Coût", `1 crédit SMS (${smsSolde} restants)`],
        ["Message", e.message],
      ],
      alertes: [
        doublon ? "Ce même SMS a déjà été envoyé à ce membre dans les dernières 24 h." : null,
        membre && membre.telephone && membre.telephone !== e.telephone ? `Le numéro a changé depuis : envoi au nouveau numéro ${membre.telephone}.` : null,
      ],
      libelleConfirmer: "Renvoyer le SMS", detailSucces: e.membreNom || "",
      messageSucces: "SMS renvoyé",
    }, async () => {
      const r = await renvoyerEnvoi(groupId, e, telephone);
      if (!r.success) throw new Error(r.error || "Le SMS n'est pas parti.");
      return r;
    });
    await recharger(); onSoldeChange?.();
    return res;
  };

  // ---------- Renvoi groupé après une recharge ----------
  const renvoyerTout = async () => {
    const ok = await confirmer({
      titre: `Renvoyer les ${aRenvoyer.length} SMS non partis ?`,
      lignes: [["SMS à renvoyer", String(aRenvoyer.length)], ["Coût", `${aRenvoyer.length} crédit(s) SMS (${smsSolde} restants)`]],
      alertes: [aRenvoyer.length > smsSolde ? "Le crédit restant ne suffit pas pour tout renvoyer : les derniers ne partiront pas." : null],
      libelleConfirmer: "Renvoyer",
    });
    if (!ok) return;
    setEnCours(true);
    let partis = 0;
    for (const e of [...aRenvoyer].reverse()) { // du plus ancien au plus récent
      const membre = membreDe(e.membreId);
      const r = await renvoyerEnvoi(groupId, e, membre?.telephone || e.telephone);
      if (r.success) partis += 1;
    }
    setEnCours(false);
    await recharger(); onSoldeChange?.();
    if (partis === aRenvoyer.length) succes("SMS renvoyés", `${partis} SMS partis`);
    else echec("Renvoi incomplet", `${partis} SMS partis, ${aRenvoyer.length - partis} toujours non partis (voir la raison dans la liste).`);
  };

  // ---------- Action d'une ligne ----------
  const action = (e) => {
    const membre = membreDe(e.membreId);
    if (estAcces(e)) {
      if (!peutRenvoyerAcces || !membre) return null;
      return <button type="button" className="adm-btn-ligne" onClick={() => onRenvoyerAcces(membre)}><KeyRound size={13} aria-hidden="true" /> Renvoyer ses accès</button>;
    }
    if (!peutRenvoyer) return null;
    const pasDeNumero = !(membre?.telephone || e.telephone) || e.raison === RAISON_PAS_DE_NUMERO;
    const invalide = /invalide/i.test(e.raison || "") && (!membre || membre.telephone === e.telephone);
    if (idsNonRegles.has(e.id) && membre && (pasDeNumero && !membre.telephone || invalide)) {
      return onCorrigerNumero
        ? <button type="button" className="adm-btn-ligne" onClick={() => onCorrigerNumero(membre)}><Phone size={13} aria-hidden="true" /> {membre.telephone ? "Corriger le n°" : "Ajouter le n°"}</button>
        : null;
    }
    return <button type="button" className="adm-btn-ligne" onClick={() => renvoyer(e)}><RotateCw size={13} aria-hidden="true" /> Renvoyer</button>;
  };

  return (
    <div className="sms-historique">
      <div className="bq-grille">
        <div className="bq-carte"><div className="bq-carte-sub">Envoyés en {libelleMois(mois)}</div><div className="bq-carte-valeur num">{nbEnvoyes}</div></div>
        <div className="bq-carte"><div className="bq-carte-sub">Non partis (à régler)</div><div className={`bq-carte-valeur num${nonRegles.length ? " sms-rouge" : ""}`}>{nonRegles.length}</div></div>
        <div className="bq-carte"><div className="bq-carte-sub">Crédits SMS restants</div><div className="bq-carte-valeur num sms-or">{smsSolde}</div></div>
      </div>

      {aRenvoyer.length > 0 && (
        <div className="sms-bandeau" role="status">
          <div>
            <b>{aRenvoyer.length} SMS ne sont pas partis : crédit épuisé.</b>{" "}
            {smsSolde > 0
              ? (peutRenvoyer ? "Le crédit est rechargé : vous pouvez les renvoyer." : "Le Commissaire aux comptes peut les renvoyer.")
              : "Rechargez d'abord le crédit SMS du groupe (Super Admin)."}
          </div>
          {peutRenvoyer && smsSolde > 0 && (
            <button type="button" className="adm-btn adm-btn-action" disabled={enCours} onClick={renvoyerTout}>
              {enCours ? "Renvoi en cours…" : `Renvoyer les ${aRenvoyer.length} SMS (${aRenvoyer.length} crédit${aRenvoyer.length > 1 ? "s" : ""})`}
            </button>
          )}
        </div>
      )}

      <div className="sms-filtres">
        <Choix nom="Filtre" valeur={filtre} onChange={setFiltre} options={[
          { valeur: "tous", libelle: "Tous" },
          { valeur: "nonpartis", libelle: `Non partis (${duMois.filter((e) => idsNonRegles.has(e.id)).length})` },
          { valeur: "envoyes", libelle: "Envoyés" },
        ]} />
        <select className="adm-input sms-mois" aria-label="Mois" value={mois} onChange={(e) => setMois(e.target.value)}>
          {moisDispo.map((m) => <option key={m} value={m}>{libelleMois(m)}</option>)}
        </select>
        <div className="sms-recherche">
          <Search size={15} aria-hidden="true" />
          <input className="adm-input" placeholder="Rechercher un membre" aria-label="Rechercher un membre" value={recherche} onChange={(e) => setRecherche(e.target.value)} />
        </div>
      </div>

      <div className="bq-table-cadre">
        <table className="bq-table sms-table">
          <thead><tr><th>Date</th><th>Membre</th><th>Type</th><th>Message</th><th>Résultat</th><th></th></tr></thead>
          <tbody>
            {liste.map((e) => (
              <tr key={e.id}>
                <td className="m num">{fmtDate(e.date)}</td>
                <td><b>{e.membreNom || "—"}</b><div className="adm-aide">{e.telephone || "— aucun numéro —"}</div></td>
                <td>{e.libelle}{e.renvoiDe && <div className="adm-aide">renvoi</div>}</td>
                <td className="sms-message">{e.message}</td>
                <td>
                  {e.statut === "envoye"
                    ? <Pastille ton="vert">Envoyé</Pastille>
                    : e.statut === "non_envoye" ? <Pastille ton="neutre">Non envoyé</Pastille> : <Pastille ton="rouge">Non parti</Pastille>}
                  {e.statut !== "envoye" && <div className={`adm-aide${idsNonRegles.has(e.id) ? " sms-rouge" : ""}`}>{raisonCourte(e)}</div>}
                  {e.statut !== "envoye" && !idsNonRegles.has(e.id) && <div className="adm-aide sms-vert">✓ renvoyé depuis</div>}
                  {e.statut === "envoye" && e.payeur && <div className="adm-aide">{e.payeur === "membre" ? "1 SMS de son solde" : "payé par le groupe"}</div>}
                  {e.envoyePar && <div className="adm-aide">par {e.envoyePar}</div>}
                </td>
                <td className="d">{action(e)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {liste.length === 0 && <div className="adm-vide">Aucun SMS dans cette liste.</div>}
      </div>
      <p className="adm-aide" style={{ marginTop: 10 }}>
        <RotateCw size={12} aria-hidden="true" /> Renvoyer : réservé au Commissaire aux comptes (droit « Renvoyer les SMS d'opérations », réglable dans Postes et droits). Chaque renvoi consomme 1 crédit et est noté dans l'historique.
        {" "}Les SMS de bienvenue contiennent un mot de passe : il est masqué ici, et seul le Président peut renvoyer les accès (avec un nouveau mot de passe provisoire).
        {" "}« Envoyé » veut dire accepté par l'opérateur ; l'historique est gardé 12 mois.
      </p>
    </div>
  );
}
