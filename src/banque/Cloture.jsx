import React, { useEffect, useMemo, useState } from "react";
import { Printer, Calculator, CheckCircle2 } from "lucide-react";
import { preparerCloture, cloturerEpargneBanque } from "../lib/banque2";
import { envoyerSMS } from "../lib/sms";
import { ChampDate, versDateISO, versDateFr } from "../ui/ChampDate";
import { useConfirmation, fmtF } from "../ui/Confirmation";
import { Fenetre, Champ, Pastille, Message, Choix, ChampMontant, nombre } from "./communs";
import { useDroits } from "../ui/Droits";
import { fetchTypesFonds, fetchFondsTousMembres } from "../lib/fonds";
import { fetchSoldesAssurance } from "../lib/assurance";
import { fetchSmsSenderId } from "../lib/groups";
import { messageCloture } from "./smsCloture";

// ============================================================
// CLÔTURE D'UNE ÉPARGNE — méthode des nombres (montant × jours)
// 1. date · 2. prêts non soldés · 3. caisse comptée · 4. partage
// et décisions · 5. relevés imprimables
// ============================================================
export function ClotureEpargne({ epargne, groupId, nomGroupe, utilisateur, version = 0, urgenceAutorisee = false, onRegler, onFermer }) {
  const { executer, confirmer } = useConfirmation();
  const { peut } = useDroits();
  const [date, setDate] = useState(epargne.dateCloture ? versDateFr(epargne.dateCloture) : "");
  const [calculBrut, setCalcul] = useState(null);
  // Intérêts : calculés par l'application (méthode des nombres), ou fixés
  // à la main (ex. 10 % du capital de chacun), case modifiable par membre.
  const [modeInterets, setModeInterets] = useState("calcul");
  const [taux, setTaux] = useState("10");
  const [manuels, setManuels] = useState({}); // { membreId: "montant saisi" }
  const calcul = useMemo(() => {
    if (!calculBrut || modeInterets !== "manuel") return calculBrut;
    const t = Number(String(taux).replace(",", ".")) || 0;
    const membres = calculBrut.membres.map((m) => {
      const saisi = manuels[m.membreId];
      const interets = saisi !== undefined && saisi !== "" ? nombre(saisi) : Math.floor((m.capital * t) / 100);
      return { ...m, interets, total: m.capital + interets, pourcentage: m.capital ? (interets * 100) / m.capital : 0 };
    });
    const cagnotte = membres.reduce((s, m) => s + m.interets, 0);
    return { ...calculBrut, membres, cagnotte, reste: 0, caisseAttendue: calculBrut.capitalMembres + cagnotte - calculBrut.capitalPrete, manuel: { taux: t } };
  }, [calculBrut, modeInterets, taux, manuels]);
  const [enCalcul, setEnCalcul] = useState(false);
  const [caisse, setCaisse] = useState("");
  const [motifEcart, setMotifEcart] = useState("");
  const [decisions, setDecisions] = useState({});
  const [nomNouvelle, setNomNouvelle] = useState(`${epargne.nom.replace(/\s*\d{4}$/, "")} ${new Date().getFullYear() + 1}`);
  const [sms, setSms] = useState(true);
  const [fini, setFini] = useState(null);
  const [erreur, setErreur] = useState("");
  const [releve, setReleve] = useState(null);
  // Répartition vers l'assurance / les fonds (décision « Répartir »)
  const [repartitions, setRepartitions] = useState({}); // { membreId: { assurance, fonds: { typeId: montant }, reconduit } }
  const [aRepartir, setARepartir] = useState(null);     // membre dont la fenêtre est ouverte
  const [typesFonds, setTypesFonds] = useState([]);
  const [soldesFonds, setSoldesFonds] = useState([]);  // [{ membreId, typeFondsId, solde }]
  const [soldesAssurance, setSoldesAssurance] = useState({}); // { membreId: solde }
  const [senderId, setSenderId] = useState("");
  useEffect(() => {
    fetchTypesFonds(groupId).then(setTypesFonds).catch(() => {});
    fetchFondsTousMembres(groupId).then(setSoldesFonds).catch(() => {});
    fetchSmsSenderId(groupId).then(setSenderId).catch(() => {});
  }, [groupId]);
  useEffect(() => {
    if (!calculBrut) return;
    fetchSoldesAssurance(groupId, calculBrut.membres.map((m) => ({ id: m.membreId })))
      .then((x) => setSoldesAssurance(Object.fromEntries(Object.entries(x).map(([id, r]) => [id, Number(r.solde) || 0]))))
      .catch(() => {});
  }, [calculBrut, groupId]);
  const soldeFonds = (membreId, typeId) => Number(soldesFonds.find((x) => x.membreId === membreId && x.typeFondsId === typeId)?.solde) || 0;
  const resumeRep = (m) => {
    const r = repartitions[m.membreId]; if (!r) return "";
    const parts = [];
    if (r.assurance > 0) parts.push(`Assurance ${fmtF(r.assurance)}`);
    for (const t of typesFonds) if ((r.fonds?.[t.id] || 0) > 0) parts.push(`${t.nom} ${fmtF(r.fonds[t.id])}`);
    if (r.reconduit > 0) parts.push(`reconduit ${fmtF(r.reconduit)}`);
    const verse = (r.assurance || 0) + Object.values(r.fonds || {}).reduce((a, v) => a + (Number(v) || 0), 0) + (r.reconduit || 0);
    if (m.total - verse > 0) parts.push(`remis ${fmtF(m.total - verse)}`);
    return parts.join(" · ");
  };

  // Brouillon : si l'application se recharge (téléphone en veille, retour
  // sur la page), la clôture en cours reprend là où elle s'était arrêtée.
  const cleBrouillon = `djangui.cloture.${epargne.id}`;
  const [brouillonLu, setBrouillonLu] = useState(false);
  useEffect(() => {
    try {
      const b = JSON.parse(localStorage.getItem(cleBrouillon) || "null");
      if (b) {
        if (b.date) setDate(b.date);
        if (b.modeInterets === "manuel" && urgenceAutorisee) setModeInterets("manuel");
        if (b.taux) setTaux(b.taux);
        if (b.manuels) setManuels(b.manuels);
        if (b.repartitions) setRepartitions(b.repartitions);
        if (b.caisse !== undefined) setCaisse(b.caisse);
        if (b.motifEcart) setMotifEcart(b.motifEcart);
        if (b.nomNouvelle) setNomNouvelle(b.nomNouvelle);
        if (b.decisions) setDecisions(b.decisions);
        if (b.calcule && b.date) setTimeout(() => calculerPour(b.date, b.decisions), 0);
      }
    } catch { /* stockage indisponible : on repart de zéro */ }
    setBrouillonLu(true);
  }, []);
  useEffect(() => {
    if (!brouillonLu || fini) return;
    try { localStorage.setItem(cleBrouillon, JSON.stringify({ date, modeInterets, taux, manuels, repartitions, caisse, motifEcart, nomNouvelle, decisions, calcule: !!calculBrut })); } catch { /* ignoré */ }
  }, [brouillonLu, date, modeInterets, taux, manuels, repartitions, caisse, motifEcart, nomNouvelle, decisions, calculBrut, fini]);

  const calculerPour = async (dateFr, decisionsGardees) => {
    const d = versDateISO(dateFr);
    if (!d) return;
    setEnCalcul(true);
    try {
      const c = await preparerCloture(groupId, epargne, d);
      setCalcul(c);
      setDecisions((x) => Object.fromEntries(c.membres.map((m) => [m.membreId, (decisionsGardees || x)[m.membreId] || "recuperer"])));
    } catch (e) { console.error(e); } finally { setEnCalcul(false); }
  };

  const calculer = async () => {
    setErreur("");
    const d = versDateISO(date);
    if (!d) { setErreur("Choisis la date de clôture (jj/mm/aaaa)."); return; }
    setEnCalcul(true);
    try {
      const c = await preparerCloture(groupId, epargne, d);
      setCalcul(c);
      setDecisions((x) => Object.fromEntries(c.membres.map((m) => [m.membreId, x[m.membreId] || "recuperer"])));
    } catch (e) {
      console.error(e);
      setErreur("Calcul impossible : " + (e.message || "erreur inconnue"));
    } finally { setEnCalcul(false); }
  };
  // Après un règlement de prêt fait depuis la clôture, on recalcule.
  useEffect(() => { if (calcul) calculer(); }, [version]);

  // Colonnes « Nombres » et « % » : seulement si elles servent (calcul automatique avec des nombres).
  const voirNombres = !!calcul && modeInterets === "calcul" && calcul.membres.some((m) => m.nombres > 0);
  const compte = caisse === "" ? null : nombre(caisse);
  const ecart = calcul && compte !== null ? compte - calcul.caisseAttendue : 0;

  const cloturer = async () => {
    setErreur("");
    if (compte === null) { setErreur("Le comptage de la caisse est obligatoire avant de clôturer."); return; }
    if (ecart !== 0 && !motifEcart.trim()) { setErreur("Il y a un écart de caisse : indique le motif."); return; }
    const reconduits = calcul.membres.filter((m) => decisions[m.membreId] === "reconduire").length;
    const repartis = calcul.membres.filter((m) => decisions[m.membreId] === "repartir");
    const sansRep = repartis.find((m) => !repartitions[m.membreId]);
    if (sansRep) { setErreur(`Indique la répartition de ${sansRep.nom} (bouton « Répartir… »).`); return; }
    const reconduitPartiel = repartis.some((m) => (repartitions[m.membreId]?.reconduit || 0) > 0);
    if ((reconduits > 0 || reconduitPartiel || calcul.pretsOuverts.length > 0) && !nomNouvelle.trim()) { setErreur("Donne un nom au nouveau cycle."); return; }
    const totAssur = repartis.reduce((t, m) => t + (repartitions[m.membreId]?.assurance || 0), 0);
    const totFonds = repartis.reduce((t, m) => t + Object.values(repartitions[m.membreId]?.fonds || {}).reduce((a, v) => a + (Number(v) || 0), 0), 0);
    const res = await executer({
      module: "clotures", niveau: "valider",
      titre: `Clôturer ${epargne.nom} ?`,
      lignes: [["Date de clôture", versDateFr(calcul.dateCloture)], ["Épargne des membres", fmtF(calcul.capitalMembres)],
        ["Intérêts à partager", `${fmtF(calcul.cagnotte)}${calcul.manuel ? " (fixés à la main)" : ""}`],
        ["Caisse attendue", fmtF(calcul.caisseAttendue)], ["Caisse comptée", fmtF(compte)], ecart ? ["Écart", `${ecart > 0 ? "+" : "−"} ${fmtF(Math.abs(ecart))} — ${motifEcart}`] : null,
        ["Récupèrent", String(calcul.membres.length - reconduits - repartis.length)], ["Reconduisent", String(reconduits)],
        repartis.length ? ["Répartissent", `${repartis.length} — assurance ${fmtF(totAssur)} · fonds ${fmtF(totFonds)} (transferts, hors caisse de séance)`] : null,
        calcul.reste ? ["Reste d'arrondi → compte de la réunion", fmtF(calcul.reste)] : null,
        calcul.pretsOuverts.length ? ["Prêts reportés au nouveau cycle", String(calcul.pretsOuverts.length)] : null].filter(Boolean),
      alertes: ["La clôture est définitive : l'épargne passe en « clôturée »."],
      libelleConfirmer: "Clôturer", detailSucces: `${epargne.nom} clôturée`,
    }, () => cloturerEpargneBanque(groupId, epargne, calcul, { decisions, nomNouvelle: nomNouvelle.trim(), caisseComptee: compte, saisiPar: utilisateur, interetsManuels: calcul.manuel || null, repartitions }));
    if (!res) return;
    if (sms) {
      // Le nom du groupe n'est répété que si le groupe n'a pas son propre expéditeur SMS.
      const prefixe = senderId ? "" : (nomGroupe || "");
      for (const m of calcul.membres) {
        if (m.total <= 0) continue;
        const decision = decisions[m.membreId] || "recuperer";
        const r = repartitions[m.membreId];
        const rep = decision === "repartir" && r ? {
          assurance: r.assurance || 0, soldeAssuranceApres: (soldesAssurance[m.membreId] || 0) + (r.assurance || 0), reconduit: r.reconduit || 0,
          fonds: typesFonds.filter((t) => (r.fonds?.[t.id] || 0) > 0).map((t) => ({ nom: t.nom, montant: r.fonds[t.id], soldeApres: soldeFonds(m.membreId, t.id) + r.fonds[t.id] })),
        } : null;
        envoyerSMS({ message: messageCloture({ prefixe, m, decision, rep, epargneNom: epargne.nom, nomNouvelle: nomNouvelle.trim() }), destinataires: [{ telephone: m.telephone, membreId: m.membreId }], groupId, libelle: "Clôture d'épargne" });
      }
    }
    try { localStorage.removeItem(cleBrouillon); } catch { /* ignoré */ }
    setFini(res);
  };

  const imprimer = (m) => { setReleve(m); setTimeout(() => window.print(), 50); };

  return (
    <Fenetre titre={`Clôture — ${epargne.nom}`} onFermer={onFermer} large>
      {!fini && (
        <>
          <div className="bq-etape"><span className="bq-num">1</span> Date de clôture</div>
          <div className="bq-ligne-champs">
            <ChampDate aujourdhuiParDefaut={false} ariaLabel="Date de clôture" value={date} onChange={(e) => setDate(e.target.value)} />
            <button type="button" className="adm-btn adm-btn-secondaire" onClick={calculer} disabled={enCalcul}><Calculator size={15} aria-hidden="true" /> {enCalcul ? "Calcul…" : calcul ? "Recalculer" : "Calculer"}</button>
          </div>
          <div className="adm-aide">Chaque franc compte pour le nombre de jours où il est resté dans la caisse jusqu'à cette date (méthode des nombres).</div>
        </>
      )}

      {calcul && !fini && (
        <>
          <div className="bq-etape"><span className="bq-num">2</span> Prêts non soldés</div>
          {calcul.pretsOuverts.length === 0 ? <div className="adm-msg adm-msg-succes">Tous les prêts sont soldés.</div> : (
            <>
              <table className="bq-table">
                <thead><tr><th>Membre</th><th className="d">Reste dû au {versDateFr(calcul.dateCloture)}</th><th></th></tr></thead>
                <tbody>{calcul.pretsOuverts.map((p) => (
                  <tr key={p.id}><td>{p.membre} {p.special && <Pastille ton="violet">Spécial</Pastille>}</td><td className="d num"><b>{fmtF(p.etat.totalDu)}</b></td>
                    <td className="d"><button type="button" className="adm-btn-ligne" onClick={() => onRegler(p)}>Régler maintenant</button></td></tr>
                ))}</tbody>
              </table>
              <Message ton="attente">S'ils ne sont pas réglés, ces prêts sont reportés au nouveau cycle (dette reportée). Leur capital ({fmtF(calcul.capitalPrete)}) n'est pas dans la caisse : il est déduit de la caisse attendue.</Message>
            </>
          )}

          <div className="bq-etape"><span className="bq-num">3</span> Comptage de la caisse (obligatoire)</div>
          <div className="bq-deux">
            <Champ label="Caisse attendue" aide={`Épargne ${fmtF(calcul.capitalMembres)} + intérêts ${fmtF(calcul.cagnotte)} − prêts dehors ${fmtF(calcul.capitalPrete)}`}>
              <div className="bq-valeur-fixe num">{fmtF(calcul.caisseAttendue)}</div>
            </Champ>
            <Champ label="Argent compté" id="cl-caisse"><ChampMontant id="cl-caisse" valeur={caisse} onChange={setCaisse} /></Champ>
          </div>
          {compte !== null && (ecart === 0
            ? <div className="adm-msg adm-msg-succes">La caisse est juste.</div>
            : <>
              <Message ton="erreur">Écart de {ecart > 0 ? "+" : "−"} {fmtF(Math.abs(ecart))} ({ecart > 0 ? "excédent" : "manque"}).</Message>
              <Champ label="Motif de l'écart (obligatoire)"><input className="adm-input" value={motifEcart} onChange={(e) => setMotifEcart(e.target.value)} placeholder="ex. Versement de Marie pas encore saisi" /></Champ>
            </>)}

          <div className="bq-etape"><span className="bq-num">4</span> Partage des intérêts et décisions</div>
          <Choix nom="Intérêts" valeur={modeInterets} onChange={async (v) => {
            if (v === "calcul") { setModeInterets("calcul"); return; }
            // Mode d'urgence : seulement l'administrateur du groupe (ou son suppléant).
            if (!urgenceAutorisee) return;
            const ok = await confirmer({
              titre: "Utiliser les intérêts fixés à la main ?", danger: true,
              lignes: [["Usage", "urgence seulement"]],
              alertes: ["À utiliser seulement si le groupe a commencé l'application en cours de cycle (prêts et intérêts faits hors de l'application).", "Ce choix et les montants saisis seront notés dans le résumé de la clôture et dans le Log."],
              libelleConfirmer: "Oui, fixer à la main",
            });
            if (ok) setModeInterets("manuel");
          }} options={[
            { valeur: "calcul", libelle: "Calculés par l'application (méthode des nombres)" },
            { valeur: "manuel", libelle: urgenceAutorisee ? "Fixés à la main (urgence)" : "🔒 Fixés à la main (administrateur)", desactive: !urgenceAutorisee },
          ]} />
          {!urgenceAutorisee && <div className="adm-aide">« Fixés à la main » est réservé à l'administrateur du groupe, en cas d'urgence (groupe qui a commencé l'application en cours de cycle).</div>}
          {modeInterets === "manuel" && (
            <div className="bq-ligne-champs">
              <Champ label="Taux sur le capital de chacun (%)" id="cl-taux" aide="Remplit la case de chaque membre (arrondi au franc inférieur). Chaque case reste modifiable.">
                <input id="cl-taux" className="adm-input" inputMode="decimal" value={taux} onChange={(e) => { setTaux(e.target.value.replace(/[^\d.,]/g, "")); setManuels({}); }} />
              </Champ>
            </div>
          )}
          <div className="bq-table-cadre">
            <table className="bq-table cl-table">
              <thead><tr><th>Membre</th><th className="d">Épargne</th>{voirNombres && <><th className="d">Nombres</th><th className="d">%</th></>}<th className="d">Intérêts</th><th className="d">Total</th><th>Décision</th><th></th></tr></thead>
              <tbody>{calcul.membres.map((m, i) => (
                <tr key={m.membreId}>
                  <td>{m.nom}</td><td className="d num">{fmtF(m.capital)}</td>
                  {voirNombres && <><td className="d num m">{Math.round(m.nombres).toLocaleString("fr-FR")}</td><td className="d num m">{m.pourcentage.toFixed(2)} %</td></>}
                  <td className="d num bq-or">{modeInterets === "manuel"
                    ? <input className="adm-input cl-interet" inputMode="numeric" enterKeyHint="next" data-rang={i} aria-label={`Intérêts de ${m.nom}`} value={manuels[m.membreId] ?? String(m.interets)}
                        onChange={(e) => setManuels((x) => ({ ...x, [m.membreId]: e.target.value.replace(/\D/g, "") }))}
                        onFocus={(e) => e.target.select()}
                        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); document.querySelector(`.cl-interet[data-rang="${i + 1}"]`)?.focus(); } }} />
                    : fmtF(m.interets)}</td><td className="d num"><b>{fmtF(m.total)}</b></td>
                  <td>
                    <select className="adm-input cl-decision" aria-label={`Décision ${m.nom}`} value={decisions[m.membreId] || "recuperer"}
                      onChange={(e) => { const v = e.target.value; if (v === "repartir") setARepartir(m); else setDecisions((x) => ({ ...x, [m.membreId]: v })); }}>
                      <option value="recuperer">Récupère</option><option value="reconduire">Reconduit</option><option value="repartir">Répartir…</option>
                    </select>
                    {decisions[m.membreId] === "repartir" && <div className="adm-aide">{resumeRep(m)} <button type="button" className="lien-bouton" onClick={() => setARepartir(m)}>modifier</button></div>}
                  </td>
                  <td className="d"><button type="button" className="adm-btn-ligne" aria-label={`Relevé de ${m.nom}`} onClick={() => imprimer(m)}><Printer size={14} aria-hidden="true" /></button></td>
                </tr>
              ))}</tbody>
              <tfoot><tr><td><b>Total</b></td><td className="d num"><b>{fmtF(calcul.capitalMembres)}</b></td>{voirNombres && <><td></td><td></td></>}
                <td className="d num bq-or"><b>{fmtF(calcul.cagnotte - calcul.reste)}</b></td><td className="d num"><b>{fmtF(calcul.membres.reduce((s, m) => s + m.total, 0))}</b></td><td></td><td></td></tr></tfoot>
            </table>
          </div>
          {calcul.reste > 0 && <div className="adm-aide">Les parts sont arrondies au franc inférieur : le reste ({fmtF(calcul.reste)}) va au compte de la réunion.</div>}
          {calcul.cagnotte === 0 && !calcul.manuel && <Message ton="attente">Aucun intérêt encaissé sur cette épargne avant la date choisie : rien à partager. Si les intérêts ont été calculés hors de l'application, choisissez « Fixés à la main ».</Message>}
          {calcul.manuel && <Message ton="info">Intérêts fixés à la main : total {fmtF(calcul.cagnotte)}. Cet argent (encaissé hors de l'application) est ajouté à l'épargne puis versé à chacun ; c'est noté dans le Log et dans le résumé de la clôture.</Message>}
          {(Object.values(decisions).includes("reconduire") || Object.entries(decisions).some(([id, d]) => d === "repartir" && (repartitions[id]?.reconduit || 0) > 0) || calcul.pretsOuverts.length > 0) && (
            <Champ label="Nom du nouveau cycle"><input className="adm-input" value={nomNouvelle} onChange={(e) => setNomNouvelle(e.target.value)} /></Champ>
          )}
          <label className="bq-case"><input type="checkbox" checked={sms} onChange={(e) => setSms(e.target.checked)} /> Envoyer à chaque membre son montant par SMS</label>
          <Message>{erreur}</Message>
          {peut("clotures", "valider")
            ? <button type="button" className="adm-btn adm-btn-action bq-plein" onClick={cloturer}>Clôturer l'épargne</button>
            : <Message ton="info">Calcul préparé. La clôture elle-même est faite par le Président (ou le poste qui valide les clôtures).</Message>}
        </>
      )}
      {!calcul && <Message>{erreur}</Message>}

      {fini && (
        <>
          <div className="adm-msg adm-msg-succes"><CheckCircle2 size={16} aria-hidden="true" /> {epargne.nom} est clôturée au {versDateFr(fini.resume.date)}.{fini.nouvelle ? ` Nouveau cycle : ${fini.nouvelle.nom}.` : ""}</div>
          <table className="bq-table">
            <thead><tr><th>Membre</th><th className="d">Total</th><th>Décision</th><th></th></tr></thead>
            <tbody>{calcul.membres.map((m) => (
              <tr key={m.membreId}><td>{m.nom}</td><td className="d num"><b>{fmtF(m.total)}</b></td><td>{decisions[m.membreId] === "reconduire" ? "Reconduit" : decisions[m.membreId] === "repartir" ? `Réparti : ${resumeRep(m)}` : "Récupère"}</td>
                <td className="d"><button type="button" className="adm-btn-ligne" onClick={() => imprimer(m)}><Printer size={14} aria-hidden="true" /> Relevé</button></td></tr>
            ))}</tbody>
          </table>
          <button type="button" className="adm-btn adm-btn-action bq-plein" onClick={onFermer}>Terminer</button>
        </>
      )}

      {releve && calcul && <Releve membre={releve} epargne={epargne} calcul={calcul} nomGroupe={nomGroupe} decision={decisions[releve.membreId]} repartition={resumeRep(releve)} />}
      {aRepartir && (
        <FenetreRepartir membre={aRepartir} typesFonds={typesFonds} actuelle={repartitions[aRepartir.membreId]}
          soldeAssurance={soldesAssurance[aRepartir.membreId] || 0} soldeFonds={(t) => soldeFonds(aRepartir.membreId, t)}
          onFermer={() => setARepartir(null)}
          onValider={(r) => { setRepartitions((x) => ({ ...x, [aRepartir.membreId]: r })); setDecisions((x) => ({ ...x, [aRepartir.membreId]: "repartir" })); setARepartir(null); }} />
      )}
    </Fenetre>
  );
}

// Relevé individuel : visible seulement à l'impression.
function Releve({ membre, epargne, calcul, nomGroupe, decision, repartition = "" }) {
  return (
    <div className="bq-releve" aria-hidden="true">
      <h2>{nomGroupe} — Relevé d'épargne</h2>
      <p><b>{membre.nom}</b> · {epargne.nom} · clôture au {versDateFr(calcul.dateCloture)}</p>
      <table>
        <thead><tr><th>Date</th><th>Opération</th><th>Montant</th><th>Solde</th><th>Jours</th><th>Nombres</th></tr></thead>
        <tbody>{(membre.lignes || []).map((l, i) => (
          <tr key={i}><td>{versDateFr(l.date)}</td><td>{l.libelle || (l.montant >= 0 ? "Versement" : "Retrait")}</td><td>{fmtF(l.montant)}</td><td>{fmtF(l.solde)}</td><td>{l.jours}</td><td>{Math.round(l.nombres).toLocaleString("fr-FR")}</td></tr>
        ))}</tbody>
      </table>
      <p>Épargne : <b>{fmtF(membre.capital)}</b> · Nombres : {Math.round(membre.nombres).toLocaleString("fr-FR")} ({membre.pourcentage.toFixed(2)} %)</p>
      <p>Part des intérêts : <b>{fmtF(membre.interets)}</b> (cagnotte totale {fmtF(calcul.cagnotte)}{calcul.manuel ? ` — fixés à la main, ${calcul.manuel.taux} % du capital` : ""})</p>
      <p>Total : <b>{fmtF(membre.total)}</b> — {decision === "reconduire" ? "reconduit dans le nouveau cycle" : decision === "repartir" ? `réparti : ${repartition}` : "à récupérer"}</p>
      <p className="bq-releve-sign">Signature du membre : ____________ &nbsp;&nbsp; Signature du trésorier : ____________</p>
    </div>
  );
}

// Répartition du total d'un membre : assurance, fonds, reconduit ; le reste est remis.
function FenetreRepartir({ membre, typesFonds, actuelle, soldeAssurance, soldeFonds, onFermer, onValider }) {
  const [assurance, setAssurance] = useState(String(actuelle?.assurance || ""));
  const [fonds, setFonds] = useState(() => Object.fromEntries(typesFonds.map((t) => [t.id, String(actuelle?.fonds?.[t.id] || "")])));
  const [reconduit, setReconduit] = useState(String(actuelle?.reconduit || ""));
  const [erreur, setErreur] = useState("");
  const a = nombre(assurance), r = nombre(reconduit);
  const fv = Object.fromEntries(Object.entries(fonds).map(([k, v]) => [k, nombre(v)]));
  const total = a + r + Object.values(fv).reduce((s, v) => s + v, 0);
  const remis = membre.total - total;
  const valider = () => {
    setErreur("");
    if (remis < 0) { setErreur(`La répartition dépasse le total (${fmtF(membre.total)}).`); return; }
    if (total === 0) { setErreur("Indique au moins un montant (sinon choisis « Récupère »)."); return; }
    onValider({ assurance: a, fonds: Object.fromEntries(Object.entries(fv).filter(([, v]) => v > 0)), reconduit: r });
  };
  return (
    <Fenetre titre={`Répartir le total de ${membre.nom}`} onFermer={onFermer}>
      <dl className="conf-lignes"><div className="conf-ligne"><dt>Total à la clôture (épargne + intérêts)</dt><dd>{fmtF(membre.total)}</dd></div></dl>
      <div className="cl-rep">
        <span>Assurance <span className="adm-aide">(solde {fmtF(soldeAssurance)}{a ? ` → ${fmtF(soldeAssurance + a)}` : ""})</span></span>
        <ChampMontant valeur={assurance} onChange={setAssurance} ariaLabel="Montant vers l'assurance" />
        {typesFonds.map((t) => (
          <React.Fragment key={t.id}>
            <span>{t.nom} <span className="adm-aide">(solde {fmtF(soldeFonds(t.id))}{fv[t.id] ? ` → ${fmtF(soldeFonds(t.id) + fv[t.id])}` : ""})</span></span>
            <ChampMontant valeur={fonds[t.id]} onChange={(v) => setFonds((x) => ({ ...x, [t.id]: v }))} ariaLabel={`Montant vers ${t.nom}`} />
          </React.Fragment>
        ))}
        <span>Reconduit dans le nouveau cycle</span>
        <ChampMontant valeur={reconduit} onChange={setReconduit} ariaLabel="Montant reconduit" />
      </div>
      <dl className="conf-lignes"><div className="conf-ligne"><dt>Récupère en espèces (le reste)</dt><dd className={remis < 0 ? "sms-rouge" : "bq-or"}>{fmtF(Math.max(remis, 0))}</dd></div></dl>
      <div className="adm-aide">Les montants vont directement dans l'assurance et les fonds du membre (transfert venant de la clôture, sans passer par la caisse de la séance).</div>
      <Message>{erreur}</Message>
      <div className="bq-actions-fenetre">
        <button type="button" className="adm-btn" onClick={onFermer}>Annuler</button>
        <button type="button" className="adm-btn adm-btn-action" onClick={valider}>Valider la répartition</button>
      </div>
    </Fenetre>
  );
}
