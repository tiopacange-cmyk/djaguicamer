import React, { useState } from "react";
import { KeyRound } from "lucide-react";
import { reinitialiserMotDePasseMembre, genererMotDePasseTemp } from "../lib/membres";
import { envoyerSMS } from "../lib/sms";
import { msgBienvenue } from "./messages";
import { noterJournal } from "../lib/journal";
import { Fenetre, Message } from "../banque/communs";

// ============================================================
// RENVOYER LES ACCÈS D'UN MEMBRE (Président)
// Nouveau mot de passe provisoire + SMS de bienvenue avec ses accès.
// L'identifiant ne change jamais. Le mot de passe est masqué dans
// l'historique des SMS.
// ============================================================
export default function RenvoyerAcces({ membre, groupId, nomGroupe, slugGroupe, raison = "", onFermer, onFait }) {
  const [motDePasse] = useState(genererMotDePasseTemp);
  const [etat, setEtat] = useState("choix"); // choix | envoi | fini
  const [erreur, setErreur] = useState("");
  const [resultat, setResultat] = useState(null);
  const message = msgBienvenue({ groupe: nomGroupe || "votre groupe", nom: membre.nom, slug: slugGroupe, identifiant: membre.identifiant, motDePasse });
  const prenom = (membre.nom || "").trim().split(/\s+/)[0];

  const confirmer = async () => {
    setErreur("");
    if (!membre.email) { setErreur("Ce membre n'a pas de compte de connexion (email manquant)."); return; }
    setEtat("envoi");
    try {
      await reinitialiserMotDePasseMembre(membre.email, motDePasse);
      noterJournal(groupId, "acces", "Accès renvoyés (nouveau mot de passe)", `${membre.nom} (identifiant ${membre.identifiant || "—"}) · SMS au ${membre.telephone || "aucun numéro"}`, true);
    } catch (e) {
      console.error(e);
      setErreur(`Le mot de passe n'a pas pu être changé : ${e.message || "erreur inconnue"}. Rien n'a été envoyé.`);
      setEtat("choix");
      return;
    }
    let sms = { success: false, error: "Aucun numéro de téléphone." };
    if (membre.telephone) {
      sms = await envoyerSMS({
        message, messageJournal: message.replace(motDePasse, "••••"),
        destinataires: [{ telephone: membre.telephone, membreId: membre.id }],
        groupId, categorie: "acces", libelle: "Accès renvoyés",
      });
    }
    setResultat(sms);
    setEtat("fini");
    onFait?.();
  };

  return (
    <Fenetre titre={`Renvoyer les accès de ${membre.nom} ?`} onFermer={onFermer}>
      {raison && <Message ton="info">{raison}</Message>}
      <dl className="conf-lignes">
        <div className="conf-ligne"><dt>Identifiant (ne change pas)</dt><dd><b>{membre.identifiant || "—"}</b></dd></div>
        <div className="conf-ligne"><dt>Nouveau mot de passe provisoire</dt><dd><b>{motDePasse}</b></dd></div>
        <div className="conf-ligne"><dt>Envoyé au</dt><dd><b>{membre.telephone || "aucun numéro"}</b></dd></div>
      </dl>

      {etat !== "fini" && (
        <>
          <Message ton="attente">L'ancien mot de passe ne fonctionnera plus. {prenom} devra choisir un nouveau mot de passe à sa prochaine connexion.</Message>
          {!membre.telephone && <Message ton="attente">Aucun numéro de téléphone : le mot de passe sera changé, mais vous devrez le transmettre vous-même au membre.</Message>}
          <div className="sms-apercu" aria-label="Aperçu du SMS">{message}</div>
          <Message>{erreur}</Message>
          <div className="bq-actions-fenetre">
            <button type="button" className="adm-btn" onClick={onFermer} disabled={etat === "envoi"}>Annuler</button>
            <button type="button" className="adm-btn adm-btn-action" onClick={confirmer} disabled={etat === "envoi"}>
              <KeyRound size={15} aria-hidden="true" /> {etat === "envoi" ? "Envoi…" : membre.telephone ? "Confirmer et envoyer" : "Changer le mot de passe"}
            </button>
          </div>
        </>
      )}

      {etat === "fini" && (
        <>
          {resultat?.success
            ? <Message ton="succes">Mot de passe changé et SMS envoyé au {membre.telephone}.</Message>
            : <Message ton="attente">Mot de passe changé, mais le SMS n'est pas parti{resultat?.error ? ` (${resultat.error})` : ""}. Transmettez vous-même au membre : identifiant <b>{membre.identifiant}</b>, mot de passe <b>{motDePasse}</b>.</Message>}
          <div className="bq-actions-fenetre">
            <button type="button" className="adm-btn adm-btn-action" onClick={onFermer}>Fermer</button>
          </div>
        </>
      )}
    </Fenetre>
  );
}
