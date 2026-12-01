// ============================================================
// SMS de clôture d'épargne : 1 seul SMS par membre (160 caractères).
// Récupère tout : message simple. Reconduit / verse / répartit : récapitulatif.
// On prend la première version qui tient en 160 caractères (mots abrégés).
// ============================================================

// Caractères hors alphabet SMS (ô, ê, â, ç…) : remplacés, sinon le SMS
// serait coupé à 70 caractères.
export function versGsm(t) {
  return String(t || "")
    .replace(/[ôö]/g, "o").replace(/[êë]/g, "e").replace(/[âä]/g, "a").replace(/[îï]/g, "i").replace(/[ûü]/g, "u")
    .replace(/ç/g, "c").replace(/Ç/g, "C").replace(/[ÔÖ]/g, "O").replace(/[ÊË]/g, "E").replace(/[ÂÄ]/g, "A").replace(/[ÎÏ]/g, "I").replace(/[ÛÜ]/g, "U")
    .replace(/[’‘]/g, "'").replace(/[«»“”]/g, '"').replace(/[–—]/g, "-").replace(/…/g, "...");
}

const f = (n) => Math.round(Number(n) || 0).toLocaleString("fr-FR").replace(/ | /g, " ");
const premierMot = (nom) => (String(nom || "").trim().split(/\s+/)[0] || "");
// « Fonds de garantie » -> « F. garantie »
const nomFondsCourt = (nom) => "F. " + String(nom || "").replace(/^fonds?\s+(de\s+|d')?/i, "").trim();
const abreger = (t, n) => (t.length > n ? t.slice(0, n).trim() + "." : t);

// m : { nom, capital, interets, total } · rep : { assurance, fonds: [{ nom, montant, soldeApres }], soldeAssuranceApres, reconduit } (ou null)
// decision : recuperer | reconduire | repartir
export function messageCloture({ prefixe = "", m, decision, rep, epargneNom, nomNouvelle }) {
  const p = premierMot(m.nom);
  const ep = epargneNom;
  const detail = `${f(m.capital)} + interets ${f(m.interets)} = ${f(m.total)} F`;
  let versions = [];

  if (decision === "reconduire") {
    versions = [
      `${p}, cloture ${ep} : ${detail} reconduits dans ${nomNouvelle}. Nouveau solde : ${f(m.total)} F.`,
      `${p}, cloture ${ep} : ${f(m.total)} F reconduits dans ${nomNouvelle}.`,
      `${p}, cloture ${abreger(ep, 14)} : ${f(m.total)} F reconduits.`,
    ];
  } else if (decision === "repartir" && rep) {
    const dests = [];
    if (rep.assurance > 0) dests.push({ long: "Assur", court: "Assur", montant: rep.assurance, solde: rep.soldeAssuranceApres, phrase: "a l'assurance" });
    for (const x of rep.fonds || []) if (x.montant > 0) dests.push({ long: nomFondsCourt(x.nom), court: abreger(nomFondsCourt(x.nom), 9), montant: x.montant, solde: x.soldeApres, phrase: `au ${x.nom}` });
    const reconduit = rep.reconduit || 0;
    const remis = Math.max(0, m.total - reconduit - dests.reduce((s, d) => s + d.montant, 0));
    // Tout dans une seule rubrique
    if (dests.length === 1 && !reconduit && !remis) {
      const d = dests[0];
      versions.push(`${p}, cloture ${ep} : ${detail} verses ${d.phrase}.${d.solde !== undefined ? ` Nouveau solde : ${f(d.solde)} F.` : ""}`);
      versions.push(`${p}, cloture ${ep} : ${f(m.total)} F verses ${d.phrase}.${d.solde !== undefined ? ` Solde : ${f(d.solde)} F.` : ""}`);
    }
    const liste = (avecSolde, mot, court, solde) => dests.map((d, i) => `${i === 0 ? "Vrt. " : ""}${court ? d.court : d.long} ${f(d.montant)}${avecSolde && d.solde !== undefined ? ` (${solde} ${f(d.solde)})` : ""}`)
      .concat(reconduit ? [`reconduit ${f(reconduit)}${mot ? ` (${nomNouvelle})` : ""}`] : [])
      .concat(remis ? [`remis ${f(remis)}`] : []).join(", ");
    versions.push(
      `${p}, cloture ${ep} : ${detail}. ${liste(true, true, false, "solde")}.`,
      `${p}, cloture ${ep} : total ${f(m.total)} F. ${liste(true, false, false, "sol.")}.`,
      `${p}, cloture ${ep} : total ${f(m.total)} F. ${liste(true, false, true, "sol.")}.`,
      `${p}, cloture ${ep} : ${f(m.total)} F. ${liste(false, false, false)}.`,
      `${p}, cloture ${abreger(ep, 14)} : ${f(m.total)} F. ${liste(false, false, true)}.`,
    );
  } else {
    versions = [
      `${p}, cloture ${ep} : épargne ${detail}, remis en espèces. Merci.`,
      `${p}, cloture ${ep} : ${detail}, remis en espèces.`,
      `${p}, cloture ${abreger(ep, 14)} : ${f(m.total)} F remis.`,
    ];
  }
  const avecPrefixe = versions.map((v) => versGsm(prefixe ? `${prefixe} : ${v}` : v));
  return avecPrefixe.find((v) => v.length <= 160) || avecPrefixe[avecPrefixe.length - 1].slice(0, 160);
}
