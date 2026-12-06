# Pointage des salariés — fonctionnement et procédures

Ce document décrit le pointage par code personnel sur un terminal autorisé, ce qu'il protège, ce qu'il ne protège pas, et la conduite à tenir en cas d'incident. Le NFC n'est pas utilisé.

## 1. Comptes et rôles

| Compte | Qui | Accès |
| --- | --- | --- |
| **Responsable** (`ADMIN_EMAILS`) | Gérant(s) | Tout le cockpit : finances, inventaire, équipe, codes, terminaux, corrections, journal. |
| **Pointage** (`STAFF_EMAILS`) | Compte partagé, connecté uniquement sur la tablette du restaurant | Écran de pointage seulement. Aucune donnée financière, aucun accès aux API du responsable. |

- Le rôle est recalculé sur le serveur à chaque requête depuis les variables d'environnement. Retirer une adresse de `STAFF_EMAILS` coupe l'accès au prochain appel, même si l'appareil reste connecté.
- Une adresse présente dans les deux listes est traitée comme responsable. N'utilisez donc **jamais** une adresse de responsable pour le compte Pointage.
- La session d'un appareil est liée au rôle sous lequel elle a été ouverte. Si le rôle d'une adresse change, l'appareil doit se reconnecter.

## 2. Codes personnels

- **Génération** : le serveur crée le code (6 chiffres par défaut, `PIN_LENGTH` de 6 à 8). Il refuse les codes prévisibles : suites, répétitions, motifs, palindromes, dates de naissance plausibles, codes courants. Chaque code est unique dans l'équipe.
- **Affichage unique** : le responsable voit le code une seule fois, à la génération, et le remet au salarié en main propre. Personne, responsable compris, ne peut le relire ensuite.
- **Stockage** : la base conserve uniquement une empreinte `HMAC-SHA-256(PIN_PEPPER, code)`. Le secret `PIN_PEPPER` reste dans les variables du serveur. Une copie de la base ne suffit donc pas à retrouver les codes. Ni les codes ni les empreintes ne sont envoyés au navigateur, et ils n'apparaissent jamais dans les journaux.
- **Réinitialisation** : un nouveau code invalide immédiatement l'ancien et ferme les sessions en cours de ce salarié.
- **Révocation et départ** : la révocation ou l'archivage supprime l'empreinte. Le code ne fonctionne plus nulle part.
- **Désactivation temporaire** : l'interrupteur « Autoriser le pointage » bloque le salarié sans supprimer son code.
- **Anciens codes** : les codes choisis à la main avant cette version restent acceptés jusqu'à leur renouvellement. Ils sont signalés « Code à renouveler ». Si deux salariés ont le même ancien code, le terminal refuse de deviner et demande un renouvellement.

> ⚠️ Changer `PIN_PEPPER` invalide **tous** les codes. Ne le changez qu'en cas de fuite du secret, puis régénérez les codes de chaque salarié.

### Protection contre les essais

- Par terminal : le terminal se bloque après 5 codes faux, pendant 1 minute, puis de plus en plus longtemps, jusqu'à 30 minutes.
- Pour tout le restaurant : 25 échecs sur une heure bloquent la saisie pendant 5 minutes, puis plus longtemps en cas de récidive.
- Pendant un blocage, même un code correct est refusé. L'attaquant ne peut donc pas savoir s'il a trouvé.
- Chaque échec est inscrit au journal, sans le code saisi.

## 3. Terminaux autorisés (anti-pointage à distance)

Seul un appareil validé par le responsable peut enregistrer des horaires.

1. Sur la tablette, connectez-vous avec le compte Pointage, puis touchez **Demander l'autorisation**. La tablette crée une clé cryptographique **non exportable**, conservée par le navigateur, et affiche un code d'appairage à 6 chiffres valable 15 minutes.
2. Dans le cockpit du responsable, ouvrez **Équipe → Terminaux de pointage → Valider**, saisissez le code affiché sur la tablette et nommez le terminal. Après 5 codes faux, la demande est annulée.
3. La tablette signe ensuite chaque requête : méthode, chemin, horodatage, identifiant unique et empreinte du corps. Le serveur refuse :
   - une signature invalide ou issue d'une autre clé ;
   - une requête de plus de 90 secondes ;
   - une requête rejouée.

Une copie des cookies ou du stockage sur un autre appareil ne suffit pas, car la clé privée ne peut pas être extraite.

- **Validité** : `TERMINAL_VALIDITY_DAYS`, 180 jours par défaut. Le bouton **Renouveler** prolonge la validité sans repasser par l'appairage. Un terminal expiré cesse de pointer jusqu'au renouvellement.
- **Révocation** : elle est immédiate. Les sessions ouvertes sur le terminal sont fermées.
- **Effacement de la tablette** : vider les données du navigateur efface la clé. Une nouvelle autorisation est alors nécessaire, ce qui est voulu.
- **Contrôle réseau facultatif** : `TERMINAL_ALLOWED_IPS` (adresses ou plages IPv4 CIDR séparées par des virgules) n'accepte que la connexion Internet du restaurant. C'est une couche supplémentaire, **pas une preuve de présence**. Une adresse IP se partage ou change, et le GPS ou le Wi-Fi se falsifient. Aucune géolocalisation n'est collectée.

### Limite assumée

Un terminal autorisé est un objet de confiance. Si quelqu'un l'emporte hors du restaurant, il peut encore pointer jusqu'à sa révocation. Fixez la tablette au comptoir et révoquez-la sans attendre en cas de perte ou de vol.

## 4. Déroulé d'un pointage

1. Le salarié tape son code. Le serveur l'identifie **uniquement à partir du code** : un identifiant de salarié envoyé par le navigateur est ignoré.
2. Le terminal affiche le prénom, le poste, le statut, l'heure de début et le temps travaillé. Seules les actions valides sont proposées : commencer, pause, reprendre, terminer.
3. L'action est horodatée **par le serveur**, stockée en UTC et affichée en heure de Paris. L'horloge de la tablette n'intervient pas.
4. Après l'action, la session se ferme. Sans action, la tablette revient au clavier au bout de 30 secondes. Rien ne reste affiché pour le salarié suivant.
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
Le responsable peut pointer depuis son propre appareil : sur la carte du salarié, le salarié saisit son code. L'événement est marqué « responsable ». Si la tablette a été effacée, refaites l'appairage (§3).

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
Révoquez le terminal tout de suite (**Équipe → Terminaux → Révoquer**). Sans terminal autorisé, la session du compte Pointage restée sur l'appareil ne permet plus aucun pointage ni aucune consultation. Si la boîte e-mail du compte Pointage était ouverte sur l'appareil, changez son mot de passe.

**Départ d'un salarié**
Terminez son service s'il est ouvert, puis archivez-le. Son code est révoqué, et ses heures restent dans l'historique et les exports.

## 7. Information des salariés (RGPD et droit du travail)

Ce texte est un point de départ. Faites-le valider par votre conseil (expert-comptable, avocat ou organisation professionnelle).

- **Finalité** : décompte du temps de travail et des pauses, établissement de la paie, respect des durées maximales et des repos (Code du travail, art. L3171-2 et suivants, D3171-8).
- **Données traitées** :
  - nom, prénom, poste, coût horaire estimé (réservé au responsable) ;
  - heures d'arrivée, de pause, de reprise et de départ ;
  - terminal utilisé ;
  - corrections avec leur motif ;
  - journal technique des tentatives de pointage.
- **Ce qui n'est pas collecté** : aucune donnée biométrique, aucune géolocalisation, aucun suivi en dehors des pointages.
- **Base légale** : obligation légale de l'employeur et exécution du contrat de travail.
- **Destinataires** : le ou les responsables du restaurant, le service paie ou l'expert-comptable.
- **Durée de conservation** : à fixer avec votre conseil. Elle est en général alignée sur la prescription des salaires, soit 3 ans pour les décomptes horaires. Le journal technique peut être conservé moins longtemps.
- **Droits** : accès, rectification et limitation auprès du responsable. Les salariés consultent leurs propres heures sur le terminal. Ils peuvent aussi saisir la CNIL.
- **Information préalable** : les salariés doivent être informés individuellement avant la mise en service, par exemple par une note remise contre signature ou un affichage. Si l'entreprise a un CSE, il doit être informé et consulté (art. L2312-38).
- **Code personnel** : il est strictement personnel. Pointer pour un collègue fausse le décompte du temps de travail. Le règlement intérieur peut le rappeler.

## 8. Mise en service

1. Appliquer la migration `0004_staff_terminals.sql` : `npm run db:migrate` avec `DIRECT_DATABASE_URL`.
2. Sur Vercel, définir :
   - `PIN_PEPPER` (secret aléatoire de 32 caractères ou plus, par exemple `openssl rand -base64 48`) ;
   - `STAFF_EMAILS` ;
   - si besoin, `PIN_LENGTH`, `TERMINAL_VALIDITY_DAYS` et `TERMINAL_ALLOWED_IPS`.
3. Dans Neon Auth, provisionner le compte Pointage, avec une adresse dédiée et sans adresse de responsable.
4. Redéployer.
5. Générer un code pour chaque salarié et renouveler les anciens codes.
6. Sur la tablette, ouvrir l'app, se connecter avec le compte Pointage, demander l'autorisation, puis la valider depuis le cockpit.
7. Informer les salariés (§7).
