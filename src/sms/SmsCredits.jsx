import React, { useEffect, useState } from "react";
import { Repeat, Gift, Plus } from "lucide-react";
import {
  fetchConfigAbonnementSms, definirConfigAbonnementSms, toggleAbonnementSms, fetchAbonnesSms, fetchDejaPreleves,
  crediterMembreSms, fetchSoldesSmsMembres, fetchMouvementsSmsMembres, fetchModeSms, definirModeSms,
} from "../lib/smsAbonnement";
import { envoyerSMS } from "../lib/sms";
import { useConfirmation } from "../ui/Confirmation";
import { Fenetre, Champ, Pastille, Message, Choix, ChampMontant, nombre } from "../banque/communs";

// ============================================================
// SMS › CRÉDITS ET ABONNEMENT
// Le groupe achète des SMS au Super Admin (son stock), puis les revend à
// ses membres : abonnement du mois, recharge, ou SMS offerts. Le membre
// est crédité, le stock du groupe débité, l'argent va dans la caisse SMS.
// ============================================================

const fmtF = (n) => `${Math.round(Number(n) || 0).toLocaleString("fr-FR")} F`;
const moisActuel = () => new Date().toISOString().slice(0, 7);
const nomMois = (m) => new Date(`${m}-01T12:00:00`).toLocaleDateString("fr-FR", { month: "long" });
const MOTIF = { abonnement: "Abonnement", recharge: "Recharge", offert: "Offert", correction: "Correction" };

export default function SmsCredits({ groupId, nomGroupe, membres, epargnes, stock, caisse, peutGerer, onChange }) {
  const { executer, confirmer } = useConfirmation();
  const [config, setConfig] = useState({ prixMensuel: 0, credits: 0 });
  const [tarif, setTarif] = useState({ prix: "", credits: "" });
  const [abonnes, setAbonnes] = useState([]);
  const [preleves, setPreleves] = useState([]);
  const [soldes, setSoldes] = useState(undefined); // null : base pas à jour
  const [mode, setMode] = useState("groupe");
  const [mouvements, setMouvements] = useState([]);
  const [fenetre, setFenetre] = useState(null); // { membre, type: "abonnement" | "recharge" }
  const mois = moisActuel();

  const recharger = async () => {
    const [c, a, p, s, md, mv] = await Promise.all([
      fetchConfigAbonnementSms(groupId).catch(() => ({ prixMensuel: 0, credits: 0 })),
      fetchAbonnesSms(groupId).catch(() => []),
      fetchDejaPreleves(groupId, mois).catch(() => []),
      fetchSoldesSmsMembres(groupId),
      fetchModeSms(groupId),
      fetchMouvementsSmsMembres(groupId),
    ]);
    setConfig(c); setTarif({ prix: String(c.prixMensuel || ""), credits: String(c.credits || "") });
    setAbonnes(a); setPreleves(p); setSoldes(s); setMode(md || "groupe"); setMouvements(mv);
  };
  useEffect(() => { recharger(); }, [groupId]);

  if (soldes === undefined) return <div className="adm-vide">Chargement…</div>;
  if (soldes === null) return <Message ton="info">Les soldes SMS des membres ne sont pas encore installés : lance le script 2026-12-solde-sms-membres.sql dans Supabase.</Message>;

  const actifs = membres.filter((m) => m.statut === "actif");
  const totalMembres = Object.values(soldes).reduce((t, n) => t + n, 0);
  const nomDe = (id) => membres.find((m) => m.id === id)?.nom || "—";

  const changerMode = async (nouveau) => {
    if (nouveau === mode) return;
    const sansSolde = actifs.filter((m) => !(soldes[m.id] > 0)).length;
    const res = await executer({
      titre: nouveau === "membre" ? "Faire payer les SMS d'opérations par chaque membre ?" : "Faire payer tous les SMS par le groupe ?",
      lignes: [["SMS d'opérations", nouveau === "membre" ? "pris sur le solde du membre" : "pris sur le stock du groupe"], ["Bienvenue, accès, rappels", "stock du groupe"]],
      alertes: [nouveau === "membre" && sansSolde ? `${sansSolde} membre(s) actif(s) ont un solde à 0 : ils ne recevront plus les SMS d'opérations tant qu'ils ne sont pas rechargés.` : null],
      libelleConfirmer: "Changer", messageSucces: "Réglage enregistré",
    }, () => definirModeSms(groupId, nouveau));
    if (res) setMode(nouveau);
  };

  const enregistrerTarif = async () => {
    const prix = nombre(tarif.prix); const credits = nombre(tarif.credits);
    const res = await executer({
      titre: "Enregistrer le tarif de l'abonnement ?",
      lignes: [["Prix par mois", fmtF(prix)], ["SMS donnés chaque mois", String(credits)]],
      messageSucces: "Tarif enregistré",
    }, () => definirConfigAbonnementSms(groupId, prix, credits));
    if (res) setConfig({ prixMensuel: prix, credits });
  };

  const basculerAbonne = async (m, coche) => {
    const ok = await confirmer({ titre: coche ? `Abonner ${m.nom} au service SMS ?` : `Désabonner ${m.nom} ?`, lignes: [["Membre", m.nom]], libelleConfirmer: "Confirmer" });
    if (!ok) return;
    try {
      await toggleAbonnementSms(m.id, coche);
      setAbonnes((prev) => (coche ? [...new Set([...prev, m.id])] : prev.filter((id) => id !== m.id)));
    } catch (e) { console.error(e); }
  };

  return (
    <div className="sms-historique">
      <div className="bq-grille">
        <div className="bq-carte"><div className="bq-carte-sub">Stock du groupe (pas encore vendu)</div><div className="bq-carte-valeur num sms-or">{stock} SMS</div></div>
        <div className="bq-carte"><div className="bq-carte-sub">Chez les membres (soldes)</div><div className="bq-carte-valeur num">{totalMembres} SMS</div></div>
        <div className="bq-carte"><div className="bq-carte-sub">Caisse SMS (argent encaissé)</div><div className="bq-carte-valeur num">{fmtF(caisse)}</div></div>
        <div className="bq-carte"><div className="bq-carte-sub">Abonnement mensuel</div><div className="bq-carte-valeur num">{config.prixMensuel > 0 ? `${fmtF(config.prixMensuel)} = ${config.credits} SMS` : "Non fixé"}</div></div>
      </div>
      {stock <= 0 && <Message ton="attente">Le stock SMS du groupe est vide : rechargez-le auprès du Super Admin (les recharges des membres et les SMS payés par le groupe sont bloqués).</Message>}

      <div>
        <div className="adm-label">Qui paie les SMS d'opérations (versements, cotisations, prêts…) ?</div>
        <div className="sms-modes" role="radiogroup" aria-label="Qui paie les SMS d'opérations">
          {[
            { k: "membre", t: "Chaque membre, sur son solde", d: "1 SMS = 1 SMS pris sur le solde du membre concerné. Solde à 0 : le SMS ne part pas (noté « solde du membre épuisé »)." },
            { k: "groupe", t: "Le groupe, pour tout le monde", d: "Tous les SMS sont pris sur le stock du groupe. Les soldes des membres ne servent pas." },
          ].map((o) => (
            <button key={o.k} type="button" role="radio" aria-checked={mode === o.k} disabled={!peutGerer}
              className={`sms-mode${mode === o.k ? " est-actif" : ""}`} onClick={() => changerMode(o.k)}>
              <b>{o.t}</b><span>{o.d}</span>
            </button>
          ))}
        </div>
      </div>

      {peutGerer && (
        <div className="sms-tarif">
          <Champ label="Prix de l'abonnement (par mois)" id="sms-prix"><ChampMontant id="sms-prix" valeur={tarif.prix} onChange={(v) => setTarif((t) => ({ ...t, prix: v }))} /></Champ>
          <Champ label="SMS donnés chaque mois" id="sms-nb"><input id="sms-nb" className="adm-input" inputMode="numeric" value={tarif.credits} onChange={(e) => setTarif((t) => ({ ...t, credits: e.target.value.replace(/\D/g, "") }))} /></Champ>
          <button type="button" className="adm-btn" onClick={enregistrerTarif}>Enregistrer le tarif</button>
        </div>
      )}

      <div className="bq-table-cadre">
        <table className="bq-table">
          <thead><tr><th>Membre</th><th>Abonné</th><th className="d">Solde SMS</th><th>{nomMois(mois)}</th><th></th></tr></thead>
          <tbody>
            {actifs.map((m) => {
              const abonne = abonnes.includes(m.id);
              const solde = soldes[m.id] || 0;
              const preleve = preleves.includes(m.id);
              return (
                <tr key={m.id}>
                  <td><b>{m.nom}</b><div className="adm-aide">{m.telephone || "— aucun numéro —"}</div></td>
                  <td>
                    <label className="sms-coche">
                      <input type="checkbox" checked={abonne} disabled={!peutGerer} onChange={(e) => basculerAbonne(m, e.target.checked)} />
                      {abonne ? <Pastille ton="vert">Oui</Pastille> : <Pastille ton="neutre">Non</Pastille>}
                    </label>
                  </td>
                  <td className="d num"><b className={solde === 0 ? "sms-rouge" : ""}>{solde}</b>{solde === 0 && mode === "membre" && <div className="adm-aide sms-rouge">plus de SMS d'opérations</div>}</td>
                  <td>{abonne ? (preleve ? <Pastille ton="vert">Prélevé ✓</Pastille> : <Pastille ton="neutre">À prélever</Pastille>) : "—"}</td>
                  <td className="d">
                    {peutGerer && abonne && !preleve && config.prixMensuel > 0 && config.credits > 0 && (
                      <button type="button" className="adm-btn adm-btn-action adm-btn-compact" onClick={() => setFenetre({ membre: m, type: "abonnement" })}>Prélever {nomMois(mois)}</button>
                    )}{" "}
                    {peutGerer && <button type="button" className="adm-btn-ligne" onClick={() => setFenetre({ membre: m, type: "recharge" })}><Plus size={13} aria-hidden="true" /> Recharger</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {mouvements.length > 0 && (
        <div>
          <div className="adm-label">Derniers mouvements</div>
          <div className="bq-table-cadre">
            <table className="bq-table">
              <thead><tr><th>Date</th><th>Membre</th><th>Motif</th><th className="d">SMS</th><th className="d">Payé</th><th>Par</th></tr></thead>
              <tbody>
                {mouvements.map((mv) => (
                  <tr key={mv.id}>
                    <td className="m">{new Date(mv.created_at).toLocaleDateString("fr-FR")}</td>
                    <td>{nomDe(mv.membre_id)}</td>
                    <td>{MOTIF[mv.motif] || mv.motif}{mv.mois ? ` ${nomMois(mv.mois)}` : ""}</td>
                    <td className="d num">+{mv.delta} <span className="adm-aide">→ {mv.solde_apres}</span></td>
                    <td className="d num">{Number(mv.montant) > 0 ? `${fmtF(mv.montant)}${mv.mode_paiement === "déduit banque" ? " (épargne)" : ""}` : "—"}</td>
                    <td className="m">{mv.par_nom || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <p className="adm-aide">Le stock du groupe se recharge auprès du Super Admin. Les SMS de bienvenue, d'accès et les rappels de séance sont payés par le groupe. Les SMS non utilisés restent sur le solde du membre d'un mois à l'autre.</p>

      {fenetre && (
        <FenetreCredit {...fenetre} groupId={groupId} nomGroupe={nomGroupe} config={config} epargnes={epargnes} stock={stock}
          soldeActuel={soldes[fenetre.membre.id] || 0} mois={mois}
          onFermer={() => setFenetre(null)} onFait={async () => { setFenetre(null); await recharger(); onChange?.(); }} />
      )}
    </div>
  );
}

function FenetreCredit({ membre, type, groupId, nomGroupe, config, epargnes, stock, soldeActuel, mois, onFermer, onFait }) {
  const { executer } = useConfirmation();
  const abonnement = type === "abonnement";
  const [nb, setNb] = useState(abonnement ? String(config.credits) : "");
  const [montant, setMontant] = useState(abonnement ? String(config.prixMensuel) : "");
  const [offert, setOffert] = useState(false);
  const [modePaiement, setModePaiement] = useState("espèces");
  const [epargneId, setEpargneId] = useState("");
  const [erreur, setErreur] = useState("");
  const n = nombre(nb);
  const prix = offert ? 0 : nombre(montant);
  const prenom = membre.nom.split(/\s+/)[0];

  const valider = async () => {
    setErreur("");
    if (n < 1) { setErreur("Indique le nombre de SMS."); return; }
    if (n > stock) { setErreur(`Le stock du groupe ne suffit pas (${stock} SMS). Rechargez-le auprès du Super Admin.`); return; }
    if (prix > 0 && modePaiement === "déduit banque" && !epargneId) { setErreur("Choisis l'épargne à débiter."); return; }
    const motif = abonnement ? "abonnement" : offert || prix === 0 ? "offert" : "recharge";
    const nouveau = soldeActuel + n;
    const res = await executer({
      titre: abonnement ? `Prélever l'abonnement de ${nomMois(mois)} — ${membre.nom} ?` : offert || prix === 0 ? `Offrir ${n} SMS à ${membre.nom} ?` : `Recharger ${membre.nom} de ${n} SMS ?`,
      lignes: [
        ["Solde SMS de " + prenom, `${soldeActuel} → ${nouveau}`],
        ["Stock du groupe", `${stock} → ${stock - n}`],
        ["Payé", prix > 0 ? `${fmtF(prix)} (${modePaiement === "déduit banque" ? "retiré de son épargne" : "espèces"})` : "Offert"],
        prix > 0 ? ["Caisse SMS", `+ ${fmtF(prix)}`] : null,
      ],
      libelleConfirmer: abonnement ? "Prélever" : offert || prix === 0 ? "Offrir" : "Recharger",
      messageSucces: "Solde SMS crédité", detailSucces: `${membre.nom} : ${nouveau} SMS`,
    }, () => crediterMembreSms(groupId, membre.id, { nb: n, motif, montant: prix, modePaiement, epargneId: prix > 0 && modePaiement === "déduit banque" ? epargneId : null, mois: abonnement ? mois : null }));
    if (res === null) return;
    // Confirmation au membre (payée par le groupe).
    const solde = typeof res === "number" ? res : nouveau;
    envoyerSMS({
      message: abonnement
        ? `Bonjour ${membre.nom}, ${nomGroupe ? `${nomGroupe} : ` : ""}abonnement SMS de ${nomMois(mois)} réglé (${fmtF(prix)}). Solde : ${solde} SMS.`
        : `Bonjour ${membre.nom}, ${nomGroupe ? `${nomGroupe} : ` : ""}${prix > 0 ? `recharge de ${n} SMS (${fmtF(prix)})` : `${n} SMS offerts`}. Solde : ${solde} SMS.`,
      destinataires: [{ telephone: membre.telephone, membreId: membre.id }], groupId, categorie: "autre", libelle: abonnement ? "Abonnement SMS" : "Recharge SMS",
    });
    onFait();
  };

  return (
    <Fenetre titre={abonnement ? `Prélever l'abonnement de ${nomMois(mois)} — ${membre.nom}` : `Recharger le solde SMS — ${membre.nom}`} onFermer={onFermer}>
      {abonnement ? (
        <dl className="conf-lignes">
          <div className="conf-ligne"><dt>Prix</dt><dd>{fmtF(config.prixMensuel)}</dd></div>
          <div className="conf-ligne"><dt>SMS du mois</dt><dd>{config.credits}</dd></div>
        </dl>
      ) : (
        <>
          <Champ label="Nombre de SMS" id="rc-nb"><input id="rc-nb" className="adm-input" inputMode="numeric" value={nb} onChange={(e) => setNb(e.target.value.replace(/\D/g, ""))} autoFocus /></Champ>
          <label className="sms-coche"><input type="checkbox" checked={offert} onChange={(e) => setOffert(e.target.checked)} /> <Gift size={14} aria-hidden="true" /> Offert (gratuit pour le membre)</label>
          {!offert && <Champ label="Montant payé" id="rc-montant"><ChampMontant id="rc-montant" valeur={montant} onChange={setMontant} /></Champ>}
        </>
      )}
      {prix > 0 && (
        <>
          <div className="adm-label">Paiement</div>
          <Choix nom="Paiement" valeur={modePaiement} onChange={setModePaiement} options={[{ valeur: "espèces", libelle: "Espèces" }, { valeur: "déduit banque", libelle: "Déduit de son épargne" }]} />
          {modePaiement === "déduit banque" && (
            <select className="adm-input" aria-label="Épargne à débiter" value={epargneId} onChange={(e) => setEpargneId(e.target.value)}>
              <option value="">Choisir l'épargne</option>
              {epargnes.map((ep) => <option key={ep.id} value={ep.id}>{ep.nom} ({fmtF(ep.solde)})</option>)}
            </select>
          )}
        </>
      )}
      <dl className="conf-lignes" style={{ marginTop: 12 }}>
        <div className="conf-ligne"><dt>Solde SMS de {prenom}</dt><dd>{soldeActuel} → <span className="sms-vert">{soldeActuel + n}</span></dd></div>
        <div className="conf-ligne"><dt>Stock du groupe</dt><dd className={n > stock ? "sms-rouge" : ""}>{stock} → {stock - n}</dd></div>
      </dl>
      <Message>{erreur}</Message>
      <div className="bq-actions-fenetre">
        <button type="button" className="adm-btn" onClick={onFermer}>Annuler</button>
        <button type="button" className="adm-btn adm-btn-action" onClick={valider}><Repeat size={15} aria-hidden="true" /> {abonnement ? "Prélever" : offert ? "Offrir" : "Recharger"}</button>
      </div>
    </Fenetre>
  );
}
