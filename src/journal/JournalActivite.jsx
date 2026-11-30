import React, { useEffect, useMemo, useState } from "react";
import { Download, Search, AlertTriangle } from "lucide-react";
import { fetchJournal } from "../lib/journal";
import { MODULES, NIVEAUX } from "../lib/postes";
import { Fenetre, Pastille, Message, Choix } from "../banque/communs";

// ============================================================
// JOURNAL D'ACTIVITÉ — qui a fait quoi, quand, avec les valeurs
// avant / après. Lecture seule : personne ne peut le modifier.
// ============================================================

const CATEGORIES = {
  argent: { l: "Argent", ton: "vert" },
  acces: { l: "Accès & droits", ton: "or" },
  controle: { l: "Contrôle", ton: "bleu" },
  reglages: { l: "Réglages", ton: "violet" },
  connexion: { l: "Connexion", ton: "neutre" },
  sms: { l: "SMS", ton: "bleu" },
};

const CHAMPS = {
  montant: "Montant", statut: "Statut", type: "Type", nom: "Nom", nom_complet: "Nom", telephone: "Téléphone", email: "Email",
  droits: "Droits", is_admin: "Accès au bureau", is_president: "Président", poste_id: "Poste", type_membre: "Type de membre",
  annule: "Annulé", annule_motif: "Motif d'annulation", annule_le: "Annulé le", date_mouvement: "Date", date_paiement: "Date",
  mode_paiement: "Paiement", regles: "Règles", regles_groupe: "Règles du groupe", sms_mode: "Qui paie les SMS",
  administrateur_id: "Administrateur", suppleant_id: "Suppléant", solde_minimum: "Solde minimum", date_fin: "Échéance",
  date_debut: "Début", taux_interet: "Taux d'intérêt", motif: "Motif", delta: "Nombre", actif: "Actif", description: "Description",
};
const CACHES = new Set(["id", "group_id", "created_at", "updated_at", "solde_apres", "auth_user_id", "profile_id", "saisi_par"]);

const fmtDate = (iso) => {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const libelleMois = (m) => new Date(`${m}-01T12:00:00`).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
const NIV = Object.fromEntries(NIVEAUX.map((n) => [n.cle, n.libelle]));

function valeur(k, v) {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "Oui" : "Non";
  if (k === "montant" && !isNaN(Number(v))) return `${Number(v).toLocaleString("fr-FR")} F`;
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

// Lignes « champ : avant → après » d'une entrée.
function changements(e) {
  const lignes = [];
  const cles = [...new Set([...Object.keys(e.avant || {}), ...Object.keys(e.apres || {})])].filter((k) => !CACHES.has(k));
  for (const k of cles) {
    const a = e.avant?.[k]; const b = e.apres?.[k];
    if (k === "droits" && (a || b) && typeof (a || b) === "object") {
      for (const m of MODULES) {
        if ((a?.[m.cle] || "aucun") !== (b?.[m.cle] || "aucun")) lignes.push({ champ: `Droits — ${m.libelle}`, avant: e.operation === "INSERT" ? null : NIV[a?.[m.cle] || "aucun"], apres: e.operation === "DELETE" ? null : NIV[b?.[m.cle] || "aucun"] });
      }
      continue;
    }
    lignes.push({ champ: CHAMPS[k] || k, avant: e.operation === "INSERT" ? null : valeur(k, a), apres: e.operation === "DELETE" ? null : valeur(k, b) });
  }
  return lignes;
}

export default function JournalActivite({ groupId, nomGroupe }) {
  const [mois, setMois] = useState(() => new Date().toISOString().slice(0, 7));
  const [entrees, setEntrees] = useState(undefined);
  const [filtre, setFiltre] = useState("tout");
  const [qui, setQui] = useState("");
  const [recherche, setRecherche] = useState("");
  const [detail, setDetail] = useState(null);

  useEffect(() => {
    setEntrees(undefined);
    const [a, m] = mois.split("-").map(Number);
    const depuis = new Date(a, m - 1, 1).toISOString();
    const jusqua = new Date(a, m, 1).toISOString();
    fetchJournal(groupId, { depuis, jusqua }).then(setEntrees);
  }, [groupId, mois]);

  const moisDispo = useMemo(() => {
    const l = []; const d = new Date();
    for (let i = 0; i < 36; i++) { l.push(new Date(d.getFullYear(), d.getMonth() - i, 15).toISOString().slice(0, 7)); }
    return l;
  }, []);

  if (entrees === undefined) return <div className="adm-vide">Chargement du journal…</div>;
  if (entrees === null) return <Message ton="info">Le journal d'activité n'est pas encore installé (script 2026-12-journal-activite.sql), ou votre compte n'a pas le droit de le consulter.</Message>;

  const auteurs = [...new Set(entrees.map((e) => e.acteur_nom).filter(Boolean))].sort();
  const q = recherche.trim().toLowerCase();
  const liste = entrees
    .filter((e) => filtre === "tout" || (filtre === "sensibles" ? e.sensible : e.categorie === filtre))
    .filter((e) => !qui || e.acteur_nom === qui)
    .filter((e) => !q || `${e.action} ${e.resume || ""} ${e.acteur_nom || ""}`.toLowerCase().includes(q));

  const aujourdhui = new Date().toDateString();
  const duJour = entrees.filter((e) => new Date(e.created_at).toDateString() === aujourdhui);

  const exporter = () => {
    const lignes = [["Date", "Heure", "Qui", "Rôle", "Action", "Détail", "Type", "Sensible", "Avant", "Après"]];
    for (const e of liste) {
      const d = new Date(e.created_at);
      const ch = changements(e);
      lignes.push([d.toLocaleDateString("fr-FR"), d.toLocaleTimeString("fr-FR"), e.acteur_nom, e.acteur_role || "", e.action, e.resume || "",
        CATEGORIES[e.categorie]?.l || e.categorie, e.sensible ? "Oui" : "",
        ch.filter((c) => c.avant !== null).map((c) => `${c.champ}: ${c.avant}`).join(" | "),
        ch.filter((c) => c.apres !== null).map((c) => `${c.champ}: ${c.apres}`).join(" | ")]);
    }
    const csv = lignes.map((l) => l.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")).join("\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a");
    a.href = url; a.download = `journal-${(nomGroupe || "groupe").replace(/[^a-z0-9]/gi, "-")}-${mois}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  };

  return (
    <div className="sms-historique">
      <div className="bq-grille">
        <div className="bq-carte"><div className="bq-carte-sub">Actions aujourd'hui</div><div className="bq-carte-valeur num">{duJour.filter((e) => e.categorie !== "connexion").length}</div></div>
        <div className="bq-carte"><div className="bq-carte-sub">Annulations / suppressions ({libelleMois(mois)})</div><div className="bq-carte-valeur num sms-rouge">{entrees.filter((e) => e.operation === "DELETE" || /annulation/.test(e.action)).length}</div></div>
        <div className="bq-carte"><div className="bq-carte-sub">Changements d'accès ({libelleMois(mois)})</div><div className="bq-carte-valeur num sms-or">{entrees.filter((e) => e.categorie === "acces" && e.sensible).length}</div></div>
        <div className="bq-carte"><div className="bq-carte-sub">Connexions aujourd'hui</div><div className="bq-carte-valeur num">{duJour.filter((e) => e.categorie === "connexion").length}</div></div>
      </div>

      <div className="sms-filtres">
        <Choix nom="Filtre" valeur={filtre} onChange={setFiltre} options={[
          { valeur: "tout", libelle: "Tout" }, { valeur: "sensibles", libelle: "⚠ Sensibles" }, { valeur: "argent", libelle: "Argent" },
          { valeur: "acces", libelle: "Accès & droits" }, { valeur: "controle", libelle: "Contrôle" }, { valeur: "reglages", libelle: "Réglages" },
          { valeur: "connexion", libelle: "Connexions" }, { valeur: "sms", libelle: "SMS" },
        ]} />
      </div>
      <div className="sms-filtres">
        <select className="adm-input sms-mois" aria-label="Qui" value={qui} onChange={(e) => setQui(e.target.value)}>
          <option value="">Qui : tout le monde</option>
          {auteurs.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
        <select className="adm-input sms-mois" aria-label="Mois" value={mois} onChange={(e) => setMois(e.target.value)}>
          {moisDispo.map((m) => <option key={m} value={m}>{libelleMois(m)}</option>)}
        </select>
        <div className="sms-recherche">
          <Search size={15} aria-hidden="true" />
          <input className="adm-input" placeholder="Rechercher (membre, action…)" aria-label="Rechercher" value={recherche} onChange={(e) => setRecherche(e.target.value)} />
        </div>
        <button type="button" className="adm-btn" onClick={exporter} disabled={!liste.length}><Download size={15} aria-hidden="true" /> Exporter (Excel)</button>
      </div>

      <div className="bq-table-cadre">
        <table className="bq-table journal-table">
          <thead><tr><th>Date</th><th>Qui</th><th>Action</th><th>Détail</th><th>Type</th></tr></thead>
          <tbody>
            {liste.map((e) => {
              const ch = e.operation === "UPDATE" ? changements(e).slice(0, 2) : [];
              return (
                <tr key={e.id} className="journal-ligne" tabIndex={0} onClick={() => setDetail(e)} onKeyDown={(ev) => { if (ev.key === "Enter") setDetail(e); }}>
                  <td className="m num">{fmtDate(e.created_at)}</td>
                  <td><b>{e.acteur_nom}</b><div className="adm-aide">{e.acteur_role || ""}</div></td>
                  <td>{e.sensible && <AlertTriangle size={14} className="sms-rouge" aria-label="Action sensible" />} {e.action}</td>
                  <td className="sms-message">
                    {e.resume}
                    {ch.map((c, i) => <div key={i} className="adm-aide">{c.champ} : <s className="sms-rouge">{c.avant}</s> → <span className="sms-vert">{c.apres}</span></div>)}
                  </td>
                  <td><Pastille ton={CATEGORIES[e.categorie]?.ton || "neutre"}>{CATEGORIES[e.categorie]?.l || e.categorie}</Pastille></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {liste.length === 0 && <div className="adm-vide">Aucune action dans cette liste.</div>}
      </div>
      <p className="adm-aide">Un clic sur une ligne ouvre le détail complet (toutes les valeurs avant / après). Ce journal est écrit par la base elle-même : personne ne peut le modifier ni l'effacer. Il est gardé 3 ans.</p>

      {detail && (
        <Fenetre titre={detail.action} onFermer={() => setDetail(null)} large>
          <dl className="conf-lignes">
            <div className="conf-ligne"><dt>Date</dt><dd>{new Date(detail.created_at).toLocaleString("fr-FR")}</dd></div>
            <div className="conf-ligne"><dt>Qui</dt><dd>{detail.acteur_nom}{detail.acteur_role ? ` (${detail.acteur_role})` : ""}</dd></div>
            {detail.resume && <div className="conf-ligne"><dt>Détail</dt><dd>{detail.resume}</dd></div>}
            <div className="conf-ligne"><dt>Type</dt><dd>{CATEGORIES[detail.categorie]?.l || detail.categorie}{detail.sensible ? " · ⚠ sensible" : ""}</dd></div>
          </dl>
          {changements(detail).length > 0 && (
            <div className="bq-table-cadre">
              <table className="bq-table">
                <thead><tr><th>Champ</th>{detail.operation !== "INSERT" && <th>Avant</th>}{detail.operation !== "DELETE" && <th>Après</th>}</tr></thead>
                <tbody>
                  {changements(detail).map((c, i) => (
                    <tr key={i}><td>{c.champ}</td>{detail.operation !== "INSERT" && <td className="sms-rouge">{c.avant}</td>}{detail.operation !== "DELETE" && <td className="sms-vert">{c.apres}</td>}</tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Fenetre>
      )}
    </div>
  );
}
