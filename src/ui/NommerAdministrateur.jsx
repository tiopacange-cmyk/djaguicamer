import React, { useEffect, useState } from "react";
import { fetchMembres } from "../lib/membres";
import { nommerAdministrateurs } from "../lib/postes";
import { useConfirmation } from "./Confirmation";
import { Fenetre, Champ, Message } from "../banque/communs";

// Super Admin : nommer (ou changer) l'administrateur et le suppléant d'un
// groupe, selon la décision de l'assemblée. Un changement demande un motif.
export default function NommerAdministrateur({ groupe, actuel, onFermer, onFait }) {
  const { executer } = useConfirmation();
  const [membres, setMembres] = useState(null);
  const [admin, setAdmin] = useState(actuel?.administrateurId || "");
  const [suppleant, setSuppleant] = useState(actuel?.suppleantId || "");
  const [motif, setMotif] = useState("");
  const [erreur, setErreur] = useState("");
  const premier = !actuel?.administrateurId;

  useEffect(() => {
    fetchMembres(groupe.id).then((m) => setMembres(m.filter((x) => x.statut === "actif"))).catch((e) => { setMembres([]); setErreur(e.message || "Impossible de charger les membres."); });
  }, [groupe.id]);

  const nom = (id) => membres?.find((m) => m.id === id)?.nom || "—";
  const valider = async () => {
    setErreur("");
    if (!admin) { setErreur("Choisis l'administrateur."); return; }
    if (suppleant && suppleant === admin) { setErreur("Le suppléant doit être une autre personne que l'administrateur."); return; }
    if (!premier && !motif.trim()) { setErreur("Indique le motif du changement (ex. décision de l'AG du …)."); return; }
    const res = await executer({
      titre: premier ? `Nommer l'administrateur de ${groupe.nom} ?` : `Changer l'administrateur de ${groupe.nom} ?`,
      lignes: [["Administrateur", nom(admin)], ["Suppléant", suppleant ? nom(suppleant) : "Aucun"], motif.trim() ? ["Motif", motif.trim()] : null].filter(Boolean),
      alertes: [
        premier ? "À partir de maintenant, seuls l'administrateur et son suppléant gèrent les postes et les droits. Le Président n'en a plus la gestion." : null,
        premier ? "Les anciens comptes « accès complet » sans poste perdent cet accès." : null,
        "Seul le rôle change : identifiants et mots de passe restent les mêmes.",
      ],
      libelleConfirmer: premier ? "Nommer" : "Changer", detailSucces: `Administrateur : ${nom(admin)}`,
    }, () => nommerAdministrateurs(groupe.id, { administrateurId: admin, suppleantId: suppleant || null, motif: motif.trim() }));
    if (res) onFait();
  };

  return (
    <Fenetre titre={`Administrateur — ${groupe.nom}`} onFermer={onFermer}>
      <div className="adm-aide">L'administrateur et son suppléant sont choisis par l'assemblée du groupe. Ils ont le contrôle total et sont les seuls à gérer les postes et les droits.</div>
      {membres === null ? <p className="adm-sous-titre">Chargement des membres…</p> : (
        <>
          <Champ label="Administrateur" id="na-admin">
            <select id="na-admin" className="adm-input" value={admin} onChange={(e) => setAdmin(e.target.value)}>
              <option value="">— choisir un membre —</option>
              {membres.map((m) => <option key={m.id} value={m.id}>{m.nom}{m.identifiant ? ` (${m.identifiant})` : ""}</option>)}
            </select>
          </Champ>
          <Champ label="Suppléant (facultatif)" id="na-suppleant">
            <select id="na-suppleant" className="adm-input" value={suppleant} onChange={(e) => setSuppleant(e.target.value)}>
              <option value="">Aucun suppléant</option>
              {membres.filter((m) => m.id !== admin).map((m) => <option key={m.id} value={m.id}>{m.nom}{m.identifiant ? ` (${m.identifiant})` : ""}</option>)}
            </select>
          </Champ>
          <Champ label={premier ? "Motif (facultatif)" : "Motif du changement"} id="na-motif">
            <input id="na-motif" className="adm-input" value={motif} onChange={(e) => setMotif(e.target.value)} placeholder="ex. Décision de l'assemblée du 30/11/2026" />
          </Champ>
        </>
      )}
      <Message>{erreur}</Message>
      <button type="button" className="adm-btn adm-btn-action bq-plein" disabled={!membres?.length} onClick={valider}>{premier ? "Nommer" : "Enregistrer le changement"}</button>
    </Fenetre>
  );
}
