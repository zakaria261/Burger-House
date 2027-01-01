# Pointage des salariés — fonctionnement et procédures

Ce document décrit le pointage par code personnel et photo sur la tablette du restaurant, ce qu'il protège, ce qu'il ne protège pas, et la conduite à tenir en cas d'incident. Le NFC n'est pas utilisé.

## 1. Comptes et rôles

| Compte | Qui | Accès |
| --- | --- | --- |
| **Responsable** (`ADMIN_EMAILS`) | Gérant(s) | Tout le cockpit : finances, inventaire, équipe, codes, terminaux, corrections, journal. |
| **Pointage** (`STAFF_EMAILS`) | Compte partagé, connecté uniquement sur la tablette du restaurant | Pointage, puis stock (sans prix) et températures pour un salarié en service. Aucune donnée financière, aucun accès aux API du responsable. |

- Le rôle est recalculé sur le serveur à chaque requête depuis les variables d'environnement. Retirer une adresse de `STAFF_EMAILS` coupe l'accès au prochain appel, même si l'appareil reste connecté.
- Une adresse présente dans les deux listes est traitée comme responsable. N'utilisez donc **jamais** une adresse de responsable pour le compte Pointage.
- La session d'un appareil est liée au rôle sous lequel elle a été ouverte. Si le rôle d'une adresse change, l'appareil doit se reconnecter.

## 2. Codes personnels

- **Génération** : le serveur crée le code à 4 chiffres. Il refuse les codes prévisibles : suites, répétitions, motifs, palindromes, dates de naissance plausibles, codes courants. Chaque code est unique dans l'équipe.
- **Affichage unique** : le responsable voit le code une seule fois, à la génération, et le remet au salarié en main propre. Personne, responsable compris, ne peut le relire ensuite.
- **Stockage** : la base conserve uniquement une empreinte `HMAC-SHA-256(PIN_PEPPER, code)`. Le secret `PIN_PEPPER` reste dans les variables du serveur. Une copie de la base ne suffit donc pas à retrouver les codes. Ni les codes ni les empreintes ne sont envoyés au navigateur, et ils n'apparaissent jamais dans les journaux.
- **Réinitialisation** : un nouveau code invalide immédiatement l'ancien et ferme les sessions en cours de ce salarié.
- **Révocation et départ** : la révocation du code ou le retrait de l'équipe supprime l'empreinte. Le code ne fonctionne plus nulle part.
- **Désactivation temporaire** : l'interrupteur « Autoriser le pointage » bloque le salarié sans supprimer son code.
- **Anciens codes** : les codes à 6 chiffres ne passent plus sur la tablette et sont signalés « Code à renouveler ». Les tout premiers codes à 4 chiffres restent acceptés. Si deux salariés ont le même ancien code, le terminal refuse de deviner et demande un renouvellement.

> ⚠️ Changer `PIN_PEPPER` invalide **tous** les codes. Ne le changez qu'en cas de fuite du secret, puis régénérez les codes de chaque salarié.

### Protection contre les essais

Un code à 4 chiffres n'a que 10 000 combinaisons : il protège contre l'erreur, moins contre une recherche obstinée. La sécurité repose donc sur l'ensemble : tablette connectée, blocage après plusieurs erreurs, photo et journal.

- Par terminal : la tablette se bloque après 8 codes faux, pendant 30 secondes, puis de plus en plus longtemps, jusqu'à 5 minutes. Un bon code remet ce compteur à zéro.
- Pour tout le restaurant : 40 échecs sur une heure bloquent la saisie pendant 2 minutes, puis jusqu'à 15 minutes. Un bon code n'efface pas ce compteur.
- Pendant un blocage, même un code correct est refusé. L'attaquant ne peut donc pas savoir s'il a trouvé.
- Chaque échec est inscrit au journal, sans le code saisi.

## 3. Tablette autorisée (anti-pointage à distance)

La connexion au compte Pointage **est** l'autorisation. Il n'y a plus de code d'appairage, de validation par le responsable ni d'expiration.

1. Sur la tablette, saisissez l'adresse du compte Pointage, puis le code reçu dans cette boîte e-mail.
2. La tablette est prête et le reste. Le responsable est prévenu par notification et la voit dans **Équipe → Tablettes de pointage**.

- **Déconnexion par le responsable** : immédiate, sessions ouvertes comprises. Il faut un nouveau code e-mail pour revenir.
- **Effacement des données du navigateur** : reconnectez la tablette de la même façon.
- **iPad** : Safari et l'icône de l'écran d'accueil ont chacun leur connexion. Ajoutez d'abord l'application à l'écran d'accueil, puis connectez-vous depuis l'icône, et utilisez toujours celle-ci.
- **Déconnexion** : seul le responsable peut déconnecter la tablette, depuis Équipe. Le menu de la tablette ne le propose plus, pour qu'un salarié ne la coupe pas par erreur.
- **Anciennes connexions** : les appareils jamais utilisés, inutilisés depuis 30 jours ou déconnectés sont rangés à part dans la liste. Ceux qui ne sont pas déconnectés restent autorisés tant que vous ne les déconnectez pas.

> ⚠️ Toute personne qui lit la boîte e-mail du compte Pointage peut connecter un appareil. Réservez cette boîte au responsable, avec un mot de passe solide.

- **Contrôle réseau facultatif** : `TERMINAL_ALLOWED_IPS` (adresses ou plages IPv4 CIDR séparées par des virgules) n'accepte que la connexion Internet du restaurant. C'est une couche supplémentaire, **pas une preuve de présence**. Une adresse IP se partage ou change, et le GPS ou le Wi-Fi se falsifient. Aucune géolocalisation n'est collectée.

### Limite assumée

Une tablette connectée est un objet de confiance. Si quelqu'un l'emporte hors du restaurant, il peut encore pointer jusqu'à sa déconnexion. Fixez la tablette au comptoir et révoquez-la sans attendre en cas de perte ou de vol.

### Photo au pointage

- La photo est prise au moment où le salarié appuie sur l'action. Aucune image n'est produite en dehors de la saisie du code et de cet écran.
- **Autorisation de la caméra** : sur iPad, **Réglages → Apps → Safari → Appareil photo → Autoriser** évite que la question revienne ; la caméra ne s'allume alors que pendant un pointage. Sans ce réglage, l'iPad pose la question une fois à chaque ouverture de l'app, et la caméra reste ouverte en veille (piste désactivée, images noires) pour ne pas la reposer à chaque salarié. Le voyant vert peut alors rester allumé : informez-en l'équipe.
- Seul le responsable peut l'ouvrir (**Équipe → Photos de pointage**), et la comparer aux photos précédentes. Il n'y a aucune reconnaissance faciale : c'est l'œil du responsable qui vérifie.
- Une caméra masquée est refusée. Si elle est en panne, le pointage reste possible et porte la mention « Sans photo », pour ne jamais perdre d'heures travaillées.
- Les photos sont supprimées après 7 jours, à la première utilisation de la tablette ou de l'app du responsable qui suit ce délai. Passé ce délai, le serveur refuse de les afficher.
- Réglages : « Toujours », « Au hasard » (environ un passage sur quatre), « Jamais ». Lire le §7 avant de garder « Toujours ».

## 4. Déroulé d'un pointage

1. Le salarié tape son code. Le serveur l'identifie **uniquement à partir du code** : un identifiant de salarié envoyé par le navigateur est ignoré.
2. Le terminal affiche le prénom, le poste, le statut, l'heure de début et le temps travaillé. Seules les actions valides sont proposées : commencer, pause, reprendre, terminer.
3. L'action est horodatée **par le serveur**, stockée en UTC et affichée en heure de Paris. L'horloge de la tablette n'intervient pas.
4. En service, le salarié peut ouvrir **Stock** et **Températures**. La session se ferme quand il quitte ou termine son service. Sans action, la tablette revient au clavier après 30 secondes, ou 2 à 3 minutes dans ces deux pages. Rien ne reste affiché pour le salarié suivant.
5. **Mes heures** montre au salarié ses propres heures, et seulement les siennes : aujourd'hui, la semaine, le mois et les services des 31 derniers jours.

Le serveur empêche :
- un double pointage d'arrivée ;
- les pointages concurrents : verrou et transaction sur l'état ;
- les doublons dus au réseau : une requête rejouée renvoie la même réponse sans nouvel enregistrement.

Chaque événement est conservé dans l'historique du service, avec sa source (terminal ou responsable), le terminal et l'identifiant de requête.

## 5. Anomalies

L'onglet Équipe signale, **sans jamais modifier les heures** :
- un service ouvert depuis plus de 14 h ;
- un service de plus de 14 h ;
- une pause en cours depuis plus de 2 h ;
- plus de 3 h de pauses au total sur un service (critique au-delà de 8 h) ;
- des horaires incohérents ;
- des services qui se chevauchent ;
- plusieurs services ouverts en même temps.

Un service normal qui passe minuit n'est pas une anomalie. Le bouton **Corriger** ouvre la correction habituelle, avec un motif obligatoire et un historique avant/après. Une anomalie de durée corrigée passe en « corrigée ».

Les données historiques existantes ne sont pas modifiées par cette version. Les anomalies passées, par exemple des pauses anormalement longues, apparaissent dans la liste pour être vérifiées une par une.

## 6. Procédures

**Code oublié**
Le responsable ouvre le salarié (⋯) et touche **Réinitialiser**. Il remet le nouveau code en main propre. L'ancien ne fonctionne plus.

**Terminal indisponible (panne, batterie, tablette effacée)**
Le responsable peut pointer depuis son propre appareil : sur la carte du salarié, le salarié saisit son code. L'événement est marqué « responsable ». Si la tablette a été effacée, reconnectez-la (§3).

**Coupure Internet**
Le terminal l'affiche et **n'enregistre rien hors connexion** : aucune heure n'est inventée ni rejouée plus tard. Notez les heures réelles sur papier. Le responsable les saisit ensuite via **Ajouter un pointage oublié**, avec le motif « coupure Internet ».

**Pointage oublié ou erroné**
Le salarié prévient le responsable, qui corrige depuis l'historique avec un motif. Le salarié voit la mention « corrigé » dans **Mes heures**.

**Suspicion de partage ou de vol de code**
1. Réinitialisez le code du salarié concerné.
2. Consultez le **Journal de pointage**.
3. Comparez les horaires suspects avec le planning ou la vidéosurveillance, dans le respect des règles qui l'encadrent.
4. Corrigez avec un motif si nécessaire. Ne supprimez jamais un service.

**Nombreux échecs ou terminal bloqué**
Le journal indique « Trop d'essais ». Le blocage se lève seul. Si cela se répète, vérifiez qui manipule la tablette et réinitialisez les codes exposés.

**Perte ou vol de la tablette**
Déconnectez-la tout de suite (**Équipe → Tablettes de pointage → Déconnecter**). Plus aucun pointage ni consultation n'y est possible. Si la boîte e-mail du compte Pointage était ouverte sur l'appareil, changez son mot de passe.

**Départ d'un salarié**
Équipe → « … » sur sa carte → **Supprimer ce salarié**. Deux choix :

- **Retirer de l'équipe et garder ses heures** : pour un vrai départ. Son code est révoqué, ses heures restent dans l'historique et les exports. Un service resté en pause est terminé au début de la pause. Un service en cours demande l'heure de fin. Dans les deux cas, l'horaire d'origine est conservé dans les corrections.
- **Tout effacer** : pour un compte de test ou une erreur. Sa fiche, ses pointages et ses photos sont supprimés sans retour possible, après saisie de son nom. Les relevés de température qu'il a signés restent, ainsi qu'une ligne dans le journal d'activité.

Les salariés retirés restent visibles dans « Anciens salariés », en bas de l'onglet Équipe.

## 7. Information des salariés (RGPD et droit du travail)

Ce texte est un point de départ. Faites-le valider par votre conseil (expert-comptable, avocat ou organisation professionnelle).

- **Finalité** : décompte du temps de travail et des pauses, établissement de la paie, respect des durées maximales et des repos (Code du travail, art. L3171-2 et suivants, D3171-8).
- **Données traitées** :
  - nom, prénom, poste, coût horaire estimé (réservé au responsable) ;
  - heures d'arrivée, de pause, de reprise et de départ ;
  - photo prise au pointage, si le réglage est actif ;
  - terminal utilisé ;
  - corrections avec leur motif ;
  - journal technique des tentatives de pointage.
- **Ce qui n'est pas collecté** : aucune donnée biométrique, aucune géolocalisation, aucun suivi en dehors des pointages.
- **Base légale** : obligation légale de l'employeur et exécution du contrat de travail.
- **Destinataires** : le ou les responsables du restaurant, le service paie ou l'expert-comptable.
- **Photo : risque à connaître.** En 2020, la CNIL a mis en demeure plusieurs employeurs qui prenaient une photo à **chaque** pointage : elle juge cette collecte excessive au regard du principe de minimisation (art. 5.1.c du RGPD). Voir [sa publication](https://cnil.fr/fr/badgeuses-photo-mise-en-demeure-de-plusieurs-employeurs-pour-collecte-excessive-de-donnees). « Au hasard » réduit la collecte sans garantir la conformité ; « Jamais » supprime ce risque. Prenez conseil avant de garder « Toujours ».
- **Durée de conservation** : 7 jours pour les photos. Pour les heures, à fixer avec votre conseil. Elle est en général alignée sur la prescription des salaires, soit 3 ans pour les décomptes horaires. Le journal technique peut être conservé moins longtemps.
- **Droits** : accès, rectification et limitation auprès du responsable. Les salariés consultent leurs propres heures sur le terminal. Ils peuvent aussi saisir la CNIL.
- **Information préalable** : les salariés doivent être informés individuellement avant la mise en service, par exemple par une note remise contre signature ou un affichage. Si l'entreprise a un CSE, il doit être informé et consulté (art. L2312-38).
- **Code personnel** : il est strictement personnel. Pointer pour un collègue fausse le décompte du temps de travail. Le règlement intérieur peut le rappeler.

## 8. Mise en service

1. Sur Vercel, définir `PIN_PEPPER` (secret aléatoire de 32 caractères ou plus, par exemple `openssl rand -base64 48`), `STAFF_EMAILS` et, si besoin, `TERMINAL_ALLOWED_IPS`.
2. Dans Neon Auth, provisionner le compte Pointage, avec une adresse dédiée.
3. Déployer en production : la base est mise à jour automatiquement (`npm run build:vercel`).
4. Générer un code à 4 chiffres pour chaque salarié.
5. Sur la tablette, ouvrir l'app, se connecter avec le compte Pointage et autoriser la caméra. Sur iPad : Réglages → Apps → Safari → Appareil photo → Autoriser.
6. Choisir le réglage des photos et informer les salariés (§7).
