import React, { useEffect, useState } from "react";
import { CalendarClock } from "lucide-react";
import { fetchCalendrier, fetchRappelsSeances, modifierSeance, annulerSeance } from "../lib/calendrier";
import { useConfirmation } from "../ui/Confirmation";
import { Fenetre, Champ, Pastille, Message } from "../banque/communs";
import { libelleRythme } from "./CalendrierSeances";

// ============================================================
// SÉANCES À VENIR — suivi des rappels automatiques
// ============================================================

const dateLongue = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit" });
const aujourdhui = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const moins = (iso, j) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() - j); return d.toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit" }); };

export default function RappelsSeances({ groupId, seances, peutGerer, onCalendrier, onChange, version }) {
  const { executer } = useConfirmation();
  const [cal, setCal] = useState(undefined);
  const [rappels, setRappels] = useState([]);
  const [edition, setEdition] = useState(null);

  useEffect(() => {
    fetchCalendrier(groupId).then(setCal);
    fetchRappelsSeances(groupId).then(setRappels);
  }, [groupId, version]);

  if (cal === undefined || cal === null) return null; // base pas encore à jour : rien à montrer

  const auj = aujourdhui();
  const visibles = seances
    .filter((s) => s.date >= auj || rappels.some((r) => r.seance_id === s.id))
    .filter((s) => { const d = new Date(`${s.date}T12:00:00`); return d >= new Date(Date.now() - 31 * 864e5); })
    .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 12);

  const etatRappel = (s, n) => {
    const actif = n === 1 ? cal.rappel1_actif : cal.rappel2_actif;
    if (!actif) return null;
    const r = rappels.find((x) => x.seance_id === s.id && x.numero === n);
    const libelle = n === 1 ? (cal.rappel1_jours === 1 ? "Veille" : `J-${cal.rappel1_jours}`) : "Jour J";
    if (r?.statut === "fait") return <div key={n}><Pastille ton="vert">{libelle} : {r.nb_envoyes} envoyé(s)</Pastille>{r.nb_non_envoyes > 0 && <div className="adm-aide sms-rouge">{r.nb_non_envoyes} non envoyé(s) — voir SMS › Historique</div>}</div>;
    if (r) return <div key={n}><Pastille ton="bleu">{libelle} : envoi en cours</Pastille></div>;
    if (s.statut === "annulée") return null;
    if (s.statut !== "à venir" || s.date < auj) return <div key={n} className="adm-aide">{libelle} : non envoyé</div>;
    if (!cal.actif) return <div key={n} className="adm-aide">{libelle} : rappels désactivés</div>;
    return <div key={n} className="adm-aide">{libelle} : prévu {n === 1 ? `le ${moins(s.date, cal.rappel1_jours)} à ${cal.rappel1_heure}` : `à ${cal.rappel2_heure}`}</div>;
  };

  const annuler = async (s) => {
    const res = await executer({
      titre: `Annuler la séance du ${dateLongue(s.date)} ?`, danger: true,
      lignes: [["Séance", `${dateLongue(s.date)} · ${s.heure || cal.heure}`], ["Lieu", s.lieu || "—"]],
      alertes: ["Aucun rappel ne sera envoyé pour cette séance."], libelleConfirmer: "Annuler la séance", messageSucces: "Séance annulée",
    }, () => annulerSeance(s.id));
    if (res) onChange?.();
  };

  return (
    <section className="cal-suivi">
      <div className="cal-suivi-tete">
        <div>
          <h2 className="cal-titre">Séances à venir et rappels</h2>
          <div className="adm-aide">
            {cal.actif ? <>✅ Rappels automatiques activés · {libelleRythme(cal.rythme)} à {cal.heure} · payés par le solde SMS de chaque membre</> : <>Rappels automatiques désactivés</>}
          </div>
        </div>
        {peutGerer && <button type="button" className="adm-btn" onClick={onCalendrier}><CalendarClock size={15} aria-hidden="true" /> Calendrier et rappels</button>}
      </div>
      {visibles.length > 0 ? (
        <div className="bq-table-cadre">
          <table className="bq-table">
            <thead><tr><th>Séance</th><th>Lieu</th><th>Rappels</th><th></th></tr></thead>
            <tbody>
              {visibles.map((s) => (
                <tr key={s.id}>
                  <td><b>{dateLongue(s.date)} · {s.heure || cal.heure}</b>{s.statut !== "à venir" && <div className="adm-aide">{s.statut}</div>}</td>
                  <td className="m">{s.lieu || cal.lieu || "—"}</td>
                  <td>{s.statut === "annulée" ? <Pastille ton="neutre">Séance annulée</Pastille> : [etatRappel(s, 1), etatRappel(s, 2)]}</td>
                  <td className="d">
                    {peutGerer && s.statut === "à venir" && s.date >= auj && (
                      <>
                        <button type="button" className="adm-btn-ligne" onClick={() => setEdition(s)}>Déplacer</button>{" "}
                        <button type="button" className="adm-btn-ligne adm-btn-ligne-danger" onClick={() => annuler(s)}>Annuler</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div className="adm-vide">Aucune séance à venir. {peutGerer && "Réglez le calendrier pour les créer automatiquement."}</div>}

      {edition && <DeplacerSeance seance={edition} heureDefaut={cal.heure} onFermer={() => setEdition(null)} onFait={() => { setEdition(null); onChange?.(); }} />}
    </section>
  );
}

function DeplacerSeance({ seance, heureDefaut, onFermer, onFait }) {
  const { executer } = useConfirmation();
  const [date, setDate] = useState(seance.date);
  const [heure, setHeure] = useState(seance.heure || heureDefaut);
  const [lieu, setLieu] = useState(seance.lieu || "");
  const [erreur, setErreur] = useState("");
  const valider = async () => {
    setErreur("");
    if (!date) { setErreur("Choisissez la date."); return; }
    if (date < aujourdhui()) { setErreur("La date est déjà passée."); return; }
    const res = await executer({
      titre: "Déplacer la séance ?",
      lignes: [["Avant", `${dateLongue(seance.date)} · ${seance.heure || heureDefaut} · ${seance.lieu || "—"}`], ["Après", `${dateLongue(date)} · ${heure} · ${lieu || "—"}`]],
      alertes: ["Les rappels suivront la nouvelle date (s'ils ne sont pas déjà partis)."], messageSucces: "Séance déplacée",
    }, () => modifierSeance(seance.id, { date, heure, lieu }));
    if (res) onFait();
  };
  return (
    <Fenetre titre={`Déplacer la séance du ${dateLongue(seance.date)}`} onFermer={onFermer}>
      <Champ label="Nouvelle date" id="dep-date"><input id="dep-date" type="date" className="adm-input" value={date} onChange={(e) => setDate(e.target.value)} /></Champ>
      <Champ label="Heure" id="dep-heure"><input id="dep-heure" type="time" className="adm-input" value={heure} onChange={(e) => setHeure(e.target.value)} /></Champ>
      <Champ label="Lieu" id="dep-lieu"><input id="dep-lieu" className="adm-input" value={lieu} onChange={(e) => setLieu(e.target.value)} /></Champ>
      <Message>{erreur}</Message>
      <div className="bq-actions-fenetre">
        <button type="button" className="adm-btn" onClick={onFermer}>Annuler</button>
        <button type="button" className="adm-btn adm-btn-action" onClick={valider}>Enregistrer</button>
      </div>
    </Fenetre>
  );
}
