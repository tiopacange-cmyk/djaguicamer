<?php
// Rappels SMS automatiques des séances — lancé par la tâche Cron de
// l'hébergement (par ex. toutes les heures). Il demande à la base les
// rappels dont l'heure est arrivée, envoie les SMS (1 SMS pris sur le
// solde de chaque membre ; solde à 0 = pas de rappel), puis note tout.
//
// Deux façons de le lancer :
//  • commande :  php /chemin/vers/api/rappels-seances.php
//  • adresse  :  https://votre-site/api/rappels-seances.php?cle=CRON_SECRET
// Les clés restent sur le serveur, dans config.php :
//   SUPABASE_SERVICE_KEY (clé « service_role » de Supabase) et CRON_SECRET.

$enLigneDeCommande = (php_sapi_name() === 'cli');
if (!$enLigneDeCommande) {
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: no-store');
}
@set_time_limit(230); // la tâche Cron est coupée à 4 minutes
$debut = time();

function sortir($code, $texte) {
    global $enLigneDeCommande;
    if (!$enLigneDeCommande) http_response_code($code);
    echo $texte . "\n";
    exit($code === 200 ? 0 : 1);
}

$fichierConfig = __DIR__ . '/config.php';
if (!is_file($fichierConfig)) sortir(500, 'Configuration absente (api/config.php).');
$config = require $fichierConfig;

$secret = $config['CRON_SECRET'] ?? '';
if (!$enLigneDeCommande) {
    $cle = (string) ($_GET['cle'] ?? '');
    if ($secret === '' || !hash_equals($secret, $cle)) sortir(403, 'Accès refusé.');
}

$apiKey = $config['LMT_API_KEY'] ?? '';
$apiSecret = $config['LMT_API_SECRET'] ?? '';
$senderIdDefaut = ($config['LMT_SENDER_ID'] ?? '') ?: 'TONTINE';
$urlLmt = ($config['LMT_URL'] ?? '') ?: 'https://sms.lmtgroup.com/api/v1/pushes';
$supabaseUrl = rtrim($config['SUPABASE_URL'] ?? '', '/');
$cleService = $config['SUPABASE_SERVICE_KEY'] ?? '';
if ($apiKey === '' || $apiSecret === '' || $supabaseUrl === '' || $cleService === '') {
    sortir(500, 'Configuration incomplète : LMT_API_KEY, LMT_API_SECRET, SUPABASE_URL et SUPABASE_SERVICE_KEY sont obligatoires.');
}

function appelHttp($url, $entetes, $corps = null) {
    $ch = curl_init($url);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_HTTPHEADER => $entetes, CURLOPT_TIMEOUT => 25]);
    if ($corps !== null) { curl_setopt($ch, CURLOPT_POST, true); curl_setopt($ch, CURLOPT_POSTFIELDS, $corps); }
    $reponse = curl_exec($ch);
    $statut = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    return [$statut, $reponse];
}

function rpc($fonction, $params) {
    global $supabaseUrl, $cleService;
    return appelHttp($supabaseUrl . '/rest/v1/rpc/' . $fonction, [
        'Content-Type: application/json', 'apikey: ' . $cleService, 'Authorization: Bearer ' . $cleService,
    ], json_encode($params, JSON_UNESCAPED_UNICODE));
}

// ---------- Texte du rappel ----------
$JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

function heureCourte($h) { // "15:00" -> "15h", "15:30" -> "15h30"
    if (!preg_match('/^(\d{2}):(\d{2})$/', (string) $h, $m)) return (string) $h;
    return intval($m[1]) . 'h' . ($m[2] === '00' ? '' : $m[2]);
}

function composer($modele, $t, $nom, $lieu) {
    global $JOURS;
    $d = DateTime::createFromFormat('Y-m-d', $t['date']);
    $prenom = preg_split('/\s+/', trim((string) $nom))[0] ?? '';
    $texte = strtr($modele, [
        '{prenom}' => $prenom, '{nom}' => trim((string) $nom), '{groupe}' => $t['groupe'],
        '{jour}' => $d ? $JOURS[intval($d->format('w'))] : '', '{date}' => $d ? $d->format('d/m') : $t['date'],
        '{heure}' => heureCourte($t['heure']), '{lieu}' => $lieu,
    ]);
    $texte = preg_replace('/ +([.,!])/', '$1', preg_replace('/ {2,}/', ' ', $texte));
    return trim($texte);
}

// Un seul SMS (160 caractères) : on raccourcit le lieu si besoin.
function messageCourt($modele, $t, $nom) {
    $lieu = trim((string) ($t['lieu'] ?? ''));
    $texte = composer($modele, $t, $nom, $lieu);
    while (mb_strlen($texte) > 160 && mb_strlen($lieu) > 0) {
        $lieu = mb_strlen($lieu) > 12 ? rtrim(mb_substr($lieu, 0, mb_strlen($lieu) - 6)) : '';
        $texte = composer($modele, $t, $nom, $lieu);
    }
    return mb_strlen($texte) > 160 ? mb_substr($texte, 0, 160) : $texte;
}

function normaliser($n) {
    $c = preg_replace('/\D/', '', (string) $n);
    if ($c === '') return null;
    $c = strpos($c, '237') === 0 ? $c : '237' . ltrim($c, '0');
    return preg_match('/^237\d{9}$/', $c) ? $c : null;
}

// ---------- 1. Rappels arrivés à l'heure ----------
[$st, $rep] = rpc('djangui_rappels_a_envoyer', new stdClass());
$taches = json_decode((string) $rep, true);
if ($st !== 200 || !is_array($taches)) sortir(502, 'Base injoignable ou script SQL 2026-12-rappels-seances.sql pas lancé : ' . substr((string) $rep, 0, 300));
if (count($taches) === 0) sortir(200, date('Y-m-d H:i') . ' — aucun rappel à envoyer.');

$bilan = [];
foreach ($taches as $t) {
    $lignes = [];        // résultat de chaque membre, pour la base
    $parMessage = [];    // message -> [numéro normalisé => index de ligne]
    foreach ($t['membres'] as $m) {
        $message = messageCourt($t['modele'], $t, $m['nom']);
        $ligne = ['membre_id' => $m['membre_id'], 'telephone' => $m['telephone'], 'message' => $message, 'statut' => 'echec', 'raison' => null];
        $numero = normaliser($m['telephone']);
        if (trim((string) $m['telephone']) === '') { $ligne['raison'] = 'Pas de numéro enregistré'; }
        elseif ($numero === null) { $ligne['raison'] = 'Numéro invalide : corriger le numéro du membre'; }
        elseif (intval($m['solde']) < 1) { $ligne['statut'] = 'non_envoye'; $ligne['raison'] = 'Solde SMS du membre épuisé'; }
        else { $parMessage[$message][$numero] = count($lignes); }
        $lignes[] = $ligne;
    }

    // Envoi : un appel par texte identique (sans {prenom}, un seul appel pour tout le groupe).
    foreach ($parMessage as $message => $numeros) {
        if (time() - $debut > 200) { // proche de la limite de 4 minutes
            foreach ($numeros as $i) { $lignes[$i]['raison'] = 'Temps dépassé sur le serveur : non envoyé'; }
            continue;
        }
        [$s, $r] = appelHttp($urlLmt, ['Content-Type: application/json', 'X-Api-Key: ' . $apiKey, 'X-Secret: ' . $apiSecret], json_encode([
            'senderId' => ($t['sender_id'] ?? '') ?: $senderIdDefaut, 'message' => $message,
            'msisdn' => array_map('strval', array_keys($numeros)), 'flag' => 'GSM7', 'maskedMsisdn' => false,
        ], JSON_UNESCAPED_UNICODE));
        $d = json_decode((string) $r, true);
        foreach ($numeros as $i) {
            if ($s === 201) { $lignes[$i]['statut'] = 'envoye'; }
            else { $lignes[$i]['raison'] = $r === false ? 'Erreur réseau (serveur SMS injoignable)' : 'Refusé par l\'opérateur SMS : ' . (is_array($d) ? ($d['message'] ?? 'erreur inconnue') : 'erreur inconnue'); }
        }
    }

    // ---------- 2. Débit des soldes et historique ----------
    [$s2, $r2] = rpc('djangui_rappels_terminer', ['seance' => $t['seance_id'], 'numero' => $t['numero'], 'lignes' => $lignes]);
    $nbOk = count(array_filter($lignes, function ($l) { return $l['statut'] === 'envoye'; }));
    $bilan[] = sprintf('%s — séance du %s, rappel %d : %d envoyé(s), %d non envoyé(s)%s',
        $t['groupe'], $t['date'], $t['numero'], $nbOk, count($lignes) - $nbOk, ($s2 >= 200 && $s2 < 300) ? '' : ' [historique non noté : ' . substr((string) $r2, 0, 120) . ']');
}
sortir(200, date('Y-m-d H:i') . "\n" . implode("\n", $bilan));
