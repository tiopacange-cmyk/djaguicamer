import React, { useEffect, useState } from "react";
import { CalendarClock, AlertTriangle } from "lucide-react";
import { fetchCalendrier, enregistrerCalendrier, prochainesDates, messageRappel, caracteresInterdits, JOURS, RANGS, MODELE1, MODELE2 } from "../lib/calendrier";
import { fetchSoldesSmsMembres } from "../lib/smsAbonnement";
import { useConfirmation } from "../ui/Confirmation";
import { Fenetre, Champ, Message, Choix } from "../banque/communs";

// ============================================================
// SÉANCES › CALENDRIER ET RAPPELS
// Rythme du groupe (ex. 2e et dernier dimanche), heure, lieu, et rappels
// SMS automatiques payés par le solde SMS de chaque membre.
// ============================================================

const dateLongue = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString("fr-FR", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });

export default function CalendrierSeances({ groupId, nomGroupe, membres, onFermer, onFait }) {
  const { executer } = useConfirmation();
  const [c, setC] = useState(undefined);
  const [soldes, setSoldes] = useState({});
  const [erreur, setErreur] = useState("");

  useEffect(() => {
    fetchCalendrier(groupId).then(setC);
    fetchSoldesSmsMembres(groupId).then((s) => setSoldes(s || {}));
  }, [groupId]);

  if (c === undefined) return <Fenetre titre="Calendrier et rappels" onFermer={onFermer}><div className="adm-vide">Chargement…</div></Fenetre>;
  if (c === null) return <Fenetre titre="Calendrier et rappels" onFermer={onFermer}><Message ton="info">Le calendrier n'est pas encore installé : lancez le script 2026-12-rappels-seances.sql dans Supabase.</Message></Fenetre>;

  const maj = (champs) => setC((x) => ({ ...x, ...champs }));
  const majRythme = (champs) => setC((x) => ({ ...x, rythme: { ...x.rythme, ...champs } }));
  const r = c.rythme || {};
  const dates = prochainesDates(r, 4);
  const avecNumero = membres.filter((m) => m.statut === "actif" && m.telephone);
  const aZero = avecNumero.filter((m) => !(soldes[m.id] > 0));
  const parMois = r.type === "hebdo" ? 4 : r.type === "quinzaine" ? 2 : r.type === "mensuel" ? (r.rangs || []).length : 0;
  const nbRappels = (c.rappel1_actif ? 1 : 0) + (c.rappel2_actif ? 1 : 0);
  const exemple = { groupe: nomGroupe, date: dates[0] || new Date().toISOString().slice(0, 10), heure: c.heure, lieu: c.lieu, nom: avecNumero[0]?.nom || "Jeanne Mballa" };
  const apercu1 = messageRappel(c.modele1, exemple);
  const apercu2 = messageRappel(c.modele2, exemple);

  const enregistrer = async () => {
    setErreur("");
    if (r.type === "mensuel" && !(r.rangs || []).length) { setErreur("Choisissez au moins une semaine du mois (ex. 2e, dernier)."); return; }
    if (r.type === "quinzaine" && !r.depuis) { setErreur("Indiquez la date de la prochaine séance (point de départ des 2 semaines)."); return; }
    if (!/^\d{2}:\d{2}$/.test(c.heure || "")) { setErreur("Indiquez l'heure de la séance."); return; }
    const res = await executer({
      titre: "Enregistrer le calendrier des séances ?",
      lignes: [
        ["Rythme", libelleRythme(r)], ["Heure · lieu", `${c.heure} · ${c.lieu || "—"}`],
        ["Rappels", [c.rappel1_actif ? `${c.rappel1_jours} jour(s) avant à ${c.rappel1_heure}` : null, c.rappel2_actif ? `le jour même à ${c.rappel2_heure}` : null].filter(Boolean).join(" + ") || "aucun"],
        ["Rappels automatiques", c.actif ? "✅ activés" : "désactivés"],
        c.actif && nbRappels ? ["Coût estimé", `${nbRappels} × ${parMois} séance(s) × ${avecNumero.length} membres ≈ ${nbRappels * parMois * avecNumero.length} SMS / mois (pris sur les soldes)`] : null,
      ],
      alertes: [c.actif && aZero.length ? `${aZero.length} membre(s) ont un solde SMS à 0 : ils ne recevront pas les rappels tant qu'ils ne sont pas rechargés.` : null],
      messageSucces: "Calendrier enregistré", detailSucces: (n) => (typeof n === "number" && n > 0 ? `${n} séance(s) créée(s)` : ""),
    }, () => enregistrerCalendrier(groupId, {
      actif: c.actif, rythme: r, heure: c.heure, lieu: c.lieu, rappel1_actif: c.rappel1_actif, rappel1_jours: Number(c.rappel1_jours),
      rappel1_heure: c.rappel1_heure, rappel2_actif: c.rappel2_actif, rappel2_heure: c.rappel2_heure, modele1: c.modele1, modele2: c.modele2,
    }));
    if (res !== null) onFait?.();
  };

  return (
    <Fenetre titre="Calendrier et rappels" onFermer={onFermer} large>
      <div className="cal-grille">
        <section className="cal-bloc">
          <h3>1. Quand le groupe se réunit</h3>
          <Choix nom="Rythme" valeur={r.type} onChange={(type) => majRythme({ type })} options={[
            { valeur: "hebdo", libelle: "Chaque semaine" }, { valeur: "quinzaine", libelle: "Toutes les 2 semaines" },
            { valeur: "mensuel", libelle: "Certains jours du mois" }, { valeur: "libre", libelle: "Dates libres" },
          ]} />
          {r.type !== "libre" && (
            <div className="cal-ligne">
              {r.type === "mensuel" && RANGS.map((x) => (
                <label key={x.v} className="sms-coche">
                  <input type="checkbox" checked={(r.rangs || []).includes(x.v)}
                    onChange={(e) => majRythme({ rangs: e.target.checked ? [...(r.rangs || []), x.v].sort((a, b) => (a === -1 ? 9 : a) - (b === -1 ? 9 : b)) : (r.rangs || []).filter((v) => v !== x.v) })} />
                  {x.l}
                </label>
              ))}
              <select className="adm-input cal-court" aria-label="Jour" value={r.jour ?? 0} onChange={(e) => majRythme({ jour: Number(e.target.value) })}>
                {JOURS.map((j, i) => <option key={j} value={i}>{j}</option>)}
              </select>
              {r.type === "quinzaine" && (
                <Champ label="Prochaine séance" id="cal-depuis"><input id="cal-depuis" type="date" className="adm-input" value={r.depuis || ""} onChange={(e) => majRythme({ depuis: e.target.value })} /></Champ>
              )}
            </div>
          )}
          {r.type === "libre" && <div className="adm-aide">Aucune séance créée automatiquement : créez-les une par une (« Créer une séance ») ; les rappels partent quand même pour chacune.</div>}
          <div className="cal-ligne">
            <Champ label="Heure" id="cal-heure"><input id="cal-heure" type="time" className="adm-input cal-court" value={c.heure} onChange={(e) => maj({ heure: e.target.value })} /></Champ>
            <Champ label="Lieu habituel" id="cal-lieu"><input id="cal-lieu" className="adm-input" placeholder="Ex. chez le Président (Bonamoussadi)" value={c.lieu} onChange={(e) => maj({ lieu: e.target.value })} /></Champ>
          </div>
          {dates.length > 0 && (
            <>
              <div className="adm-label">Prochaines séances</div>
              <dl className="conf-lignes">{dates.map((d) => <div key={d} className="conf-ligne"><dt>{dateLongue(d)} · {c.heure}</dt><dd>à venir</dd></div>)}</dl>
            </>
          )}
          <div className="adm-aide">Les séances des 3 prochains mois sont créées toutes seules. Chacune peut ensuite être déplacée ou annulée : le rappel suit.</div>
        </section>

        <section className="cal-bloc">
          <h3>2. Rappels SMS</h3>
          <div className="cal-ligne">
            <label className="sms-coche"><input type="checkbox" checked={c.rappel1_actif} onChange={(e) => maj({ rappel1_actif: e.target.checked })} /> Rappel</label>
            <select className="adm-input cal-court" aria-label="Jours avant" value={c.rappel1_jours} onChange={(e) => maj({ rappel1_jours: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{n === 1 ? "la veille" : `${n} jours avant`}</option>)}
            </select>
            <span>à</span>
            <input type="time" className="adm-input cal-court" aria-label="Heure du rappel" value={c.rappel1_heure} onChange={(e) => maj({ rappel1_heure: e.target.value })} />
          </div>
          <ModeleSms id="m1" valeur={c.modele1} apercu={apercu1} onChange={(modele1) => maj({ modele1 })} onDefaut={() => maj({ modele1: MODELE1 })} />
          <div className="cal-ligne">
            <label className="sms-coche"><input type="checkbox" checked={c.rappel2_actif} onChange={(e) => maj({ rappel2_actif: e.target.checked })} /> Rappel le jour même à</label>
            <input type="time" className="adm-input cal-court" aria-label="Heure du rappel du jour même" value={c.rappel2_heure} onChange={(e) => maj({ rappel2_heure: e.target.value })} />
          </div>
          <ModeleSms id="m2" valeur={c.modele2} apercu={apercu2} onChange={(modele2) => maj({ modele2 })} onDefaut={() => maj({ modele2: MODELE2 })} />

          <dl className="conf-lignes">
            <div className="conf-ligne"><dt>Payé par</dt><dd>le solde SMS de chaque membre (1 SMS par rappel)</dd></div>
            <div className="conf-ligne"><dt>Membres actifs avec un numéro</dt><dd>{avecNumero.length}</dd></div>
            {parMois > 0 && <div className="conf-ligne"><dt>Coût estimé</dt><dd>{nbRappels} rappel(s) × {parMois} séance(s) × {avecNumero.length} = {nbRappels * parMois * avecNumero.length} SMS / mois</dd></div>}
          </dl>
          {aZero.length > 0 && <Message ton="attente"><AlertTriangle size={14} aria-hidden="true" /> {aZero.length} membre(s) ont un solde SMS à 0 : ils ne recevront pas les rappels tant qu'ils ne sont pas rechargés (SMS › Crédits et abonnement).</Message>}
          <label className="sms-coche cal-activer"><input type="checkbox" checked={c.actif} onChange={(e) => maj({ actif: e.target.checked })} /> <b>Activer les rappels automatiques</b></label>
        </section>
      </div>
      <Message>{erreur}</Message>
      <div className="bq-actions-fenetre">
        <button type="button" className="adm-btn" onClick={onFermer}>Annuler</button>
        <button type="button" className="adm-btn adm-btn-action" onClick={enregistrer}><CalendarClock size={15} aria-hidden="true" /> Enregistrer le calendrier</button>
      </div>
    </Fenetre>
  );
}

function ModeleSms({ id, valeur, apercu, onChange, onDefaut }) {
  const interdits = caracteresInterdits(apercu);
  return (
    <div className="cal-modele">
      <label className="adm-label" htmlFor={`cal-${id}`}>Message — mots remplacés : {"{prenom} {groupe} {jour} {date} {heure} {lieu}"}</label>
      <textarea id={`cal-${id}`} className="adm-input" rows={3} value={valeur} onChange={(e) => onChange(e.target.value)} />
      <div className="sms-apercu" aria-label="Aperçu">{apercu}</div>
      <div className="adm-aide">
        {apercu.length} / 160 caractères (1 SMS){interdits.length ? <span className="sms-rouge"> · à éviter : {interdits.join(" ")} (le SMS serait coupé à 70 caractères)</span> : null}
        {" · "}<button type="button" className="lien-bouton" onClick={onDefaut}>remettre le modèle proposé</button>
      </div>
    </div>
  );
}

export function libelleRythme(r) {
  if (!r) return "—";
  if (r.type === "hebdo") return `chaque ${JOURS[r.jour ?? 0]}`;
  if (r.type === "quinzaine") return `un ${JOURS[r.jour ?? 0]} sur deux`;
  if (r.type === "libre") return "dates libres";
  const rangs = (r.rangs || []).map((v) => RANGS.find((x) => x.v === v)?.l).filter(Boolean);
  return `${rangs.join(" et ")} ${JOURS[r.jour ?? 0]} du mois`;
}
