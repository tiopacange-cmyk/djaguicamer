<?php
// Envoi de SMS via l'API LMT Group, pour un hébergement PHP (LWS, cPanel…).
// La clé API et le secret restent sur le serveur, dans config.php, et ne
// sont JAMAIS envoyés au navigateur. Seul un utilisateur connecté à
// l'application (jeton Supabase valide) peut déclencher un envoi.

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function repondre($code, $donnees) {
    http_response_code($code);
    echo json_encode($donnees, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function appelHttp($url, $entetes, $corps = null) {
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_HTTPHEADER => $entetes,
        CURLOPT_TIMEOUT => 20,
    ]);
    if ($corps !== null) {
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_POSTFIELDS, $corps);
    }
    $reponse = curl_exec($ch);
    $statut = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $erreur = curl_error($ch);
    curl_close($ch);
    return [$statut, $reponse, $erreur];
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    repondre(405, ['error' => 'Méthode non autorisée.']);
}

$fichierConfig = __DIR__ . '/config.php';
if (!is_file($fichierConfig)) {
    repondre(500, ['error' => 'Configuration SMS absente sur le serveur (api/config.php).']);
}
$config = require $fichierConfig;

$apiKey = $config['LMT_API_KEY'] ?? '';
$apiSecret = $config['LMT_API_SECRET'] ?? '';
$senderIdDefaut = ($config['LMT_SENDER_ID'] ?? '') ?: 'TONTINE';
$supabaseUrl = rtrim($config['SUPABASE_URL'] ?? '', '/');
$supabaseAnon = $config['SUPABASE_ANON_KEY'] ?? '';

if ($apiKey === '' || $apiSecret === '') {
    repondre(500, ['error' => 'Clé API SMS non configurée sur le serveur.']);
}
if ($supabaseUrl === '' || $supabaseAnon === '') {
    repondre(500, ['error' => 'Supabase non configuré sur le serveur.']);
}

// Vérifie que l'appel vient d'un utilisateur connecté à l'application.
$autorisation = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
if (!preg_match('/^Bearer\s+(\S+)$/i', $autorisation, $m)) {
    repondre(401, ['error' => 'Connexion requise pour envoyer un SMS.']);
}
[$statutAuth, , ] = appelHttp($supabaseUrl . '/auth/v1/user', [
    'apikey: ' . $supabaseAnon,
    'Authorization: Bearer ' . $m[1],
]);
if ($statutAuth !== 200) {
    repondre(401, ['error' => 'Session expirée ou invalide.']);
}

$payload = json_decode(file_get_contents('php://input'), true);
if (!is_array($payload)) {
    repondre(400, ['error' => 'Corps de requête invalide.']);
}

$message = $payload['message'] ?? '';
$msisdn = $payload['msisdn'] ?? null;
$groupId = $payload['groupId'] ?? '';
$flag = $payload['flag'] ?? '';

if (!is_string($message) || $message === '' || !is_array($msisdn) || count($msisdn) === 0) {
    repondre(400, ['error' => 'message et msisdn (tableau) sont obligatoires.']);
}
if (mb_strlen($message) > 900) {
    repondre(400, ['error' => 'Message trop long (900 caractères au plus).']);
}
if (!is_string($groupId) || !preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i', $groupId)) {
    repondre(400, ['error' => 'Groupe manquant pour l\'envoi du SMS.']);
}

// Historique (facultatif) : catégorie, type, membre de chaque numéro.
$journal = is_array($payload['journal'] ?? null) ? $payload['journal'] : null;
$categorie = is_string($journal['categorie'] ?? null) ? $journal['categorie'] : 'operation';
$libelle = is_string($journal['libelle'] ?? null) ? mb_substr($journal['libelle'], 0, 80) : '';
$messageJournal = is_string($journal['message'] ?? null) && $journal['message'] !== '' ? $journal['message'] : $message;
$renvoiDe = is_string($journal['renvoiDe'] ?? null) ? $journal['renvoiDe'] : null;
$membreDuNumero = []; // numéro saisi -> id du membre
foreach (($journal['destinataires'] ?? []) as $d) {
    if (is_array($d) && isset($d['telephone'])) $membreDuNumero[(string) $d['telephone']] = is_string($d['membreId'] ?? null) ? $d['membreId'] : null;
}

// Cameroun : 237 + 9 chiffres. Les autres numéros sont écartés (et notés).
$msisdnNormalises = [];
$saisiDuNumero = []; // numéro normalisé -> numéro saisi
$invalides = [];
foreach ($msisdn as $n) {
    $chiffres = preg_replace('/\D/', '', (string) $n);
    if ($chiffres === '') continue;
    $normal = strpos($chiffres, '237') === 0 ? $chiffres : '237' . ltrim($chiffres, '0');
    if (!preg_match('/^237\d{9}$/', $normal)) { $invalides[] = (string) $n; continue; }
    $msisdnNormalises[] = $normal;
    $saisiDuNumero[$normal] = (string) $n;
}
$msisdnNormalises = array_values(array_unique($msisdnNormalises));
if (count($msisdnNormalises) > 500) {
    repondre(400, ['error' => 'Trop de destinataires (500 au plus par envoi).']);
}

// Appelle une fonction de la base AU NOM de la personne connectée.
function rpcSupabase($supabaseUrl, $supabaseAnon, $jeton, $fonction, $params) {
    return appelHttp($supabaseUrl . '/rest/v1/rpc/' . $fonction, [
        'Content-Type: application/json',
        'apikey: ' . $supabaseAnon,
        'Authorization: Bearer ' . $jeton,
    ], json_encode($params));
}

// Note les SMS dans l'historique (table sms_envois). N'interrompt jamais l'envoi.
function journaliser($numeros, $statut, $raison = null, $payeurs = []) {
    global $supabaseUrl, $supabaseAnon, $m, $groupId, $membreDuNumero, $saisiDuNumero, $categorie, $libelle, $messageJournal, $renvoiDe;
    if (count($numeros) === 0) return false;
    $lignes = [];
    foreach ($numeros as $n) {
        $saisi = $saisiDuNumero[$n] ?? $n;
        $lignes[] = [
            'membre_id' => $membreDuNumero[$saisi] ?? null, 'telephone' => $saisi, 'categorie' => $categorie,
            'libelle' => $libelle, 'message' => $messageJournal, 'statut' => $statut, 'raison' => is_array($raison) ? ($raison[$n] ?? null) : $raison, 'renvoi_de' => $renvoiDe,
            'payeur' => $payeurs[$n] ?? null,
        ];
    }
    [$st, $rep, ] = rpcSupabase($supabaseUrl, $supabaseAnon, $m[1], 'djangui_sms_journaliser', ['gid' => $groupId, 'lignes' => $lignes]);
    if ($st < 200 || $st >= 300) { error_log('Historique SMS impossible : ' . $rep); return false; }
    return true;
}

// Répond en notant le résultat pour les numéros donnés.
function echouer($code, $raison, $numeros, $extra = []) {
    $note = journaliser($numeros, 'echec', $raison);
    repondre($code, array_merge(['error' => $raison, 'journalise' => $note], $extra));
}

$journalInvalides = journaliser($invalides, 'echec', 'Numéro invalide : corriger le numéro du membre');
if (count($msisdnNormalises) === 0) {
    repondre(400, ['error' => count($invalides) ? 'Numéro invalide : corriger le numéro du membre.' : 'Aucun numéro de téléphone valide.', 'journalise' => $journalInvalides || count($invalides) === 0]);
}

// Membre d'un numéro (normalisé), pour la base.
function membreDe($n) {
    global $membreDuNumero, $saisiDuNumero;
    return $membreDuNumero[$saisiDuNumero[$n] ?? $n] ?? null;
}

// La base vérifie : bureau de CE groupe (ou super admin), stock du groupe,
// et (si le groupe l'a choisi) le solde SMS de chaque membre. Elle renvoie
// le nom d'expéditeur du groupe : le navigateur ne choisit pas l'expéditeur.
$lignesPreparer = array_map(function ($n) { return ['numero' => $n, 'membre_id' => membreDe($n)]; }, $msisdnNormalises);
[$statutAuto, $reponseAuto, ] = rpcSupabase($supabaseUrl, $supabaseAnon, $m[1], 'djangui_sms_preparer', ['gid' => $groupId, 'categorie' => $categorie, 'lignes' => $lignesPreparer]);
$auto = json_decode((string) $reponseAuto, true);
$soldesMembres = true;
if ($statutAuto === 404 || (is_array($auto) && ($auto['code'] ?? '') === 'PGRST202')) {
    // Base pas encore à jour (script du solde SMS par membre pas lancé) : ancien contrôle.
    $soldesMembres = false;
    [$statutAuto, $reponseAuto, ] = rpcSupabase($supabaseUrl, $supabaseAnon, $m[1], 'djangui_sms_autoriser', ['gid' => $groupId, 'nb' => count($msisdnNormalises)]);
    $auto = json_decode((string) $reponseAuto, true);
}
if ($statutAuto !== 200 || !is_array($auto)) {
    $raison = is_array($auto) && isset($auto['message']) ? $auto['message'] : 'Envoi de SMS refusé.';
    echouer(403, $raison, $msisdnNormalises);
}
$senderId = ($auto['sender_id'] ?? '') ?: $senderIdDefaut;
$payeurs = is_array($auto['payeurs'] ?? null) ? $auto['payeurs'] : [];
$refus = is_array($auto['refus'] ?? null) ? $auto['refus'] : [];

// Membres dont le solde SMS est épuisé : rien n'est envoyé, c'est noté.
$aEnvoyer = array_values(array_filter($msisdnNormalises, function ($n) use ($refus) { return !isset($refus[$n]); }));
$refuses = array_values(array_filter($msisdnNormalises, function ($n) use ($refus) { return isset($refus[$n]); }));
$journalRefus = journaliser($refuses, 'non_envoye', $refus);
if (count($aEnvoyer) === 0) {
    repondre(409, ['error' => 'Solde SMS du membre épuisé : SMS non envoyé.', 'journalise' => $journalRefus, 'nonEnvoyes' => count($refuses)]);
}

[$statut, $reponse, $erreur] = appelHttp(($config['LMT_URL'] ?? '') ?: 'https://sms.lmtgroup.com/api/v1/pushes', [
    'Content-Type: application/json',
    'X-Api-Key: ' . $apiKey,
    'X-Secret: ' . $apiSecret,
], json_encode([
    'senderId' => $senderId,
    'message' => $message,
    'msisdn' => $aEnvoyer,
    'flag' => $flag ?: 'GSM7',
    'maskedMsisdn' => false,
], JSON_UNESCAPED_UNICODE));

if ($reponse === false) {
    error_log('Erreur d\'envoi SMS : ' . $erreur);
    echouer(500, 'Erreur réseau lors de l\'envoi du SMS (serveur SMS injoignable).', $aEnvoyer);
}

$data = json_decode($reponse, true);
if (!is_array($data)) $data = [];

if ($statut !== 201) {
    echouer($statut ?: 502, 'Refusé par l\'opérateur SMS : ' . ($data['message'] ?? 'erreur inconnue') . '.', $aEnvoyer, ['details' => $data]);
}

// Après un envoi réussi : la base débite le solde des membres et/ou le stock du groupe.
if ($soldesMembres) {
    $lignesDebit = array_map(function ($n) use ($payeurs) { return ['membre_id' => membreDe($n), 'payeur' => $payeurs[$n] ?? 'groupe']; }, $aEnvoyer);
    [$statutDecompte, $reponseDecompte, ] = rpcSupabase($supabaseUrl, $supabaseAnon, $m[1], 'djangui_sms_debiter', ['gid' => $groupId, 'lignes' => $lignesDebit]);
} else {
    [$statutDecompte, $reponseDecompte, ] = rpcSupabase($supabaseUrl, $supabaseAnon, $m[1], 'djangui_sms_decompter', ['gid' => $groupId, 'nb' => count($aEnvoyer)]);
}
if ($statutDecompte < 200 || $statutDecompte >= 300) {
    error_log('Décompte SMS impossible pour ' . $groupId . ' : ' . $reponseDecompte);
}

$journalOk = journaliser($aEnvoyer, 'envoye', null, $payeurs);
repondre(200, array_merge(['success' => true], $data, ['journalise' => $journalOk, 'invalides' => $invalides, 'nonEnvoyes' => count($refuses)]));
