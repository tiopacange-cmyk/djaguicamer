// SMS de bienvenue envoyé à la création d'un membre : toujours UN seul SMS
// (160 caractères maximum). On prend la version la plus complète qui tient.
// Sans ê/â/ç/’ : ces caractères font passer le SMS de 160 à 70 caractères.
export function msgBienvenue({ groupe, nom, slug, identifiant, motDePasse }) {
  const lien = `djangui.3tsolutioncm.com${slug ? "/" + slug : ""}`;
  const prenom = (nom || "").trim().split(/\s+/)[0] || "";
  const sig = "\nby 3TSOLUTION";
  const versions = [
    `Bienvenue chez ${groupe}, ${nom} ! Connexion : ${lien} Identifiant : ${identifiant} Mot de passe provisoire : ${motDePasse}${sig}`,
    `Bienvenue chez ${groupe}, ${prenom} ! Connexion : ${lien} Identifiant : ${identifiant} Mot de passe provisoire : ${motDePasse}${sig}`,
    `Bienvenue chez ${groupe}, ${prenom} ! ${lien} Identifiant : ${identifiant} Mot de passe : ${motDePasse}${sig}`,
    `${groupe} : bienvenue ${prenom} ! ${lien} Id : ${identifiant} Mdp : ${motDePasse}${sig}`,
    `Bienvenue ${prenom} ! ${lien} Id : ${identifiant} Mdp : ${motDePasse}${sig}`,
    `${lien} Id : ${identifiant} Mdp : ${motDePasse}`,
  ];
  return versions.find((v) => v.length <= 160) || versions[versions.length - 1].slice(0, 160);
}
