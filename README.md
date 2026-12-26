# Burger House · Le cockpit

Application interne Next.js, React et TypeScript pour Burger House à Saint-Rambert-d’Albon. Interface adaptée à l’iPhone, installable sur l’écran d’accueil, police système Apple, modes clair et sombre.

## Données réelles uniquement

La version 3 ne contient aucun mode de démonstration et n’injecte ni chiffre d’affaires, ni dépense, ni salarié, ni note. Un restaurant neuf commence avec un registre vide et aucun objectif quotidien. Les écrans se remplissent avec les saisies enregistrées par le responsable. L’app ne lit pas automatiquement une caisse ou un compte bancaire externe.

- Recettes classées par canal (CB, Mypos, espèces ou Uber) et dépenses suivies par catégorie, fournisseur ou salarié, avec quantités et prix unitaires. Les nouvelles recettes séparent les quatre canaux sans possibilité de sélectionner un paiement incohérent.
- Ajout des salariés avec code personnel, début de service, pauses, reprise et départ.
- Relevés de température, objectif à définir, exports CSV et sauvegarde JSON sans codes de pointage.
- Annulation d’une écriture sans suppression de sa trace.

## Dépenses sans libellé

Une dépense se saisit avec un montant, une catégorie choisie d’un geste (Gfd, Carrefour, Ingrédients, Emballages, Gasoil, Salaires…), la date et le paiement. Fournisseur, note et détail des achats restent facultatifs, sous « Plus de détails ». L’écriture prend le nom du fournisseur s’il est saisi, sinon celui de la catégorie.

## Recettes du jour et relevé

Les recettes se saisissent sans libellé : une seule fiche **Recettes du jour** présente les quatre canaux (CB, Mypos, espèces, Uber). Il suffit de remplir les montants encaissés ; chaque canal devient une écriture distincte, et les montants déjà saisis pour la même journée sont rappelés pour éviter les doublons.

**Activité → Relevé des recettes** affiche, selon la période choisie, la journée canal par canal, chaque jour du mois (jour 1, jour 2…) ou chaque mois de l’année, avec les totaux, la part de chaque canal et la moyenne. Le relevé s’exporte en CSV (virgule décimale, lisible directement dans Excel) ou en version imprimable (enregistrer en PDF depuis le partage iOS). Sur iPhone, les exports passent par la feuille de partage.

## Inventaire

L’onglet **Stock** gère l’inventaire du restaurant :

- **Produits de la carte** : 84 ingrédients déduits des plats publiés sur bhouse26.fr (le site ne donne pas les recettes), chacun avec les plats qui l’utilisent. Tout est coché par défaut ; le responsable décoche les erreurs, puis modifie ou supprime (y compris en sélection multiple) à tout moment.
- **Articles** : unité de comptage, zone de stockage, fournisseur, seuil d’alerte, stock idéal, prix d’achat et DLC la plus proche.
- **Comptage** zone par zone avec boutons + / −, validation en un geste quand la quantité est identique au théorique, mode à l’aveugle et brouillon conservé sur le téléphone. Seuls les écarts créent un mouvement.
- **Réception de livraison** : les quantités entrent en stock, les prix d’achat sont mis à jour et la dépense correspondante peut être créée automatiquement dans le registre.
- **Pertes** avec motif (périmé, abîmé, erreur, repas du personnel, offert) et valeur perdue du mois.
- **Liste de commande** calculée pour revenir au stock idéal, regroupée par fournisseur, modifiable et envoyable par SMS / WhatsApp, puis réceptionnable en un geste.
- **À traiter maintenant** : DLC dépassées, ruptures, DLC proches, articles sous le seuil et ruptures estimées d’après la consommation des 14 derniers jours.

### Routine du lundi (commande GFD)

Les commandes GFD (Easy CMD, commande.gfdlyon.fr) se passent le lundi pour la semaine du mardi au dimanche. La carte **Commande de la semaine** guide les trois étapes :

1. **Compter ce qui reste** : à la validation du comptage, la commande s’ouvre directement.
2. **Passer la commande** : la quantité proposée couvre les jours de service choisis (6 par défaut) d’après la consommation des 4 dernières semaines, plus le seuil d’alerte comme sécurité, moins le stock restant. Sans historique, elle remonte au stock idéal. Avec le colisage renseigné sur l’article, elle est arrondie au carton entier et saisie en colis. GFD apparaît en premier, avec un lien vers Easy CMD et une case à cocher par ligne pour suivre la saisie (réinitialisée chaque semaine). « Commande passée » enregistre la commande.
3. **Contrôler la livraison** : la réception reprend la commande ; une quantité corrigée (0 = non livré) signale les produits manquants.

L’app ne se connecte pas au compte GFD : la saisie sur Easy CMD reste manuelle. Les commandes sont conservées avec les métadonnées du restaurant (40 dernières), sans migration de schéma.

Chaque mouvement conserve l’auteur, la date, la quantité et la valeur. Les 3 000 mouvements les plus récents sont conservés. La migration `0003_inventory.sql` doit être appliquée (`npm run db:migrate`) avant de publier cette version.

Les montants sont stockés en centimes. Le gain net mis en avant est `recettes encaissées − dépenses saisies`. Le coût horaire des pointages est une estimation distincte : il ne crée pas automatiquement une dépense salariale et ne constitue pas un calcul de paie.

## Hébergement Vercel

**La base publiée est Postgres sur Neon.** SQLite n’est utilisé qu’en développement local sans configuration cloud. Aucun fichier de données n’est créé sur le système de fichiers de Vercel.

Les données sont conservées côté serveur et partagées entre les appareils autorisés. Les transactions, les numéros de version et les identifiants de requête protègent les saisies simultanées et les répétitions de requêtes.

Les fonctions Vercel et la base sont situées dans la région de Francfort. Le pool Postgres utilise `@vercel/functions` pour gérer son cycle de vie sur Vercel Fluid Compute.

### Variables serveur

Configurer ces variables dans le projet Vercel :

```text
DATABASE_URL                 Connexion Postgres poolée
NEON_AUTH_BASE_URL           URL Managed Better Auth du restaurant
NEON_AUTH_COOKIE_SECRET      Secret aléatoire d’au moins 32 caractères
ADMIN_EMAILS                 Adresses autorisées séparées par des virgules
STAFF_EMAILS                 Compte partagé de la tablette de pointage
PIN_PEPPER                   Secret des codes de pointage (32 caractères minimum)
TERMINAL_ALLOWED_IPS         Facultatif : réseau du restaurant (IP ou plages CIDR)
```

`DIRECT_DATABASE_URL` est réservé aux migrations, dans un fichier `.env.local` exclu de Git. Aucun secret ne doit être préfixé par `NEXT_PUBLIC_`.

### Migrations

Le schéma Postgres est versionné dans `migrations/postgres/`. Sur Vercel, la commande de build `npm run build:vercel` les applique automatiquement avant chaque mise en production : si une migration échoue, le build échoue et la version en ligne reste en place. Les déploiements de prévisualisation ne modifient jamais la base. Pour les appliquer à la main :

```sh
npm run db:migrate
```

Le script utilise la connexion directe (`DIRECT_DATABASE_URL`, sinon `DATABASE_URL`), une transaction et un verrou. Il refuse une migration déjà appliquée dont le contenu aurait changé. Aucune migration n’est exécutée au cours des requêtes utilisateur.

### Accès privé

L’accès passe par un code à usage unique envoyé à l’adresse autorisée du responsable. Les comptes autorisés sont provisionnés dans Neon Auth ; l’inscription publique est désactivée. Après vérification du code, un identifiant d’appareil opaque est conservé dans un cookie `__Host-` HttpOnly, Secure, SameSite=Lax. Seule son empreinte est stockée dans Postgres. Cette session reste valable jusqu’à la déconnexion volontaire ou la révocation ; le cookie est renouvelé à chaque visite (400 jours de conservation demandés au navigateur). L’expiration de la session OTP ne déconnecte plus l’appareil. Les routes de données vérifient la session et l’adresse autorisée à chaque accès. iOS ou le navigateur peuvent néanmoins supprimer les données du site ; une nouvelle connexion devient alors nécessaire. La déconnexion révoque la session serveur, annule les notifications de cet appareil et efface les cookies et la copie locale.

Deux rôles existent. Les adresses de `ADMIN_EMAILS` ouvrent le cockpit complet. Celles de `STAFF_EMAILS` ouvrent uniquement l’écran de pointage : leurs requêtes vers les API de données, de notifications et d’administration de l’équipe sont refusées par le serveur. Le rôle est recalculé à chaque requête.

L’envoi des codes utilise le fournisseur email configuré dans Neon Auth. Un fournisseur SMTP dédié est à configurer pour l’exploitation courante, selon les [recommandations Neon](https://neon.com/docs/auth/production-checklist).

Une API indisponible et une véritable coupure réseau sont signalées séparément. Une absence de configuration renvoie un diagnostic explicite, sans repli vers une fausse base ou des données d’exemple.

## Pointage des salariés

La tablette du restaurant est connectée une fois au compte Pointage avec le code reçu par e-mail ; elle reste ensuite autorisée, sans autre validation. Le salarié tape son code à 4 chiffres, puis commence, met en pause, reprend ou termine son service. Une photo est prise au moment du pointage et n’est visible que par le responsable (réglage « Toujours », « Au hasard » ou « Jamais », suppression après 30 jours). Une fois en service, le salarié ouvre les onglets **Stock** (quantités et photos des produits, sans prix) et **Températures**.

Fonctionnement, garanties, limites, procédures d’incident et information des salariés : [docs/pointage-salaries.md](docs/pointage-salaries.md).

## Températures

L’onglet **Températures** remplace la feuille Excel : une ligne par jour, les machines positives puis négatives, les observations et les initiales. L’équipe saisit les relevés sur la tablette après avoir pointé ; le responsable peut en ajouter, saisir un jour noté sur papier, corriger avec un motif, régler les machines et leurs plages, exporter en PDF (feuille du mois, synthèse par machine, écarts, visa du responsable) ou en CSV, et imprimer sur une page A4. Une valeur hors plage exige une observation. Les plages par défaut (0 à 4 °C, −18 °C maximum) sont à vérifier selon le plan de maîtrise sanitaire du restaurant.

Les anciennes notes de service ne sont plus affichées, mais restent dans la base et la sauvegarde JSON.

## Pointages oubliés et corrections

Dans **Équipe → Ajouter un pointage**, le responsable peut enregistrer un service oublié. Le crayon de chaque ligne permet de corriger l’arrivée, le départ et les pauses, ou de terminer un service resté ouvert. Les horaires sont interprétés en heure de Paris ; les heures ambiguës au changement d’heure demandent de choisir le passage. Les chevauchements, horaires futurs et pauses trop longues sont refusés côté serveur.

Un motif est obligatoire. Chaque pointage conserve ses versions avant/après, l’auteur et l’horodatage dans son propre historique, y compris après la rotation du journal général. La correction recalcule les heures et leur coût estimé. Pour un service encore en pause, le champ représente les pauses déjà terminées ; en fermant ce service, il représente le total des pauses.

## Notifications de Douwi

Web Push envoie les arrivées, pauses, reprises et départs aux téléphones abonnés des responsables désignés, selon les préférences de chacun. `zakaria_rahou@yahoo.fr` est désormais autorisé à les activer. Le compte de Douwi pourra être ajouté lorsqu’il communiquera son adresse. Chaque téléphone doit donner son autorisation ; une adresse email seule ne constitue pas un abonnement Push.

Configurer côté serveur `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (URL HTTPS de l’app) et les destinataires dans `PUSH_RECIPIENT_EMAILS` (liste séparée par des virgules). `PUSH_RECIPIENT_EMAIL` permet aussi de conserver le destinataire Douwi. Générer une seule paire VAPID avec `web-push.generateVAPIDKeys()` et garder la clé privée hors de Git. Quand Douwi donne son adresse : provisionner son compte vérifié dans Neon Auth, l’ajouter à `ADMIN_EMAILS`, définir `PUSH_RECIPIENT_EMAIL` sur cette même adresse, puis redéployer. Les clés VAPID et le destinataire `zakaria_rahou@yahoo.fr` sont configurés sur Vercel. Seules les adresses présentes à la fois dans les destinataires Push et dans `ADMIN_EMAILS` peuvent s’abonner et recevoir les événements. Ajouter Douwi conserve les notifications de Zakaria.

Chaque responsable se connecte ensuite sur son téléphone et choisit **Réglages → Activer sur ce téléphone**. Sur iPhone : iOS 16.4 minimum, app ouverte depuis l’écran d’accueil, puis autorisation du système. Un bouton permet d’envoyer un test et les préférences permettent de choisir les événements. [Documentation Apple / WebKit](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

Le pointage et sa notification sont enregistrés dans la même transaction Postgres. L’envoi s’exécute après la réponse HTTP. Une erreur réseau conserve la notification pour une nouvelle tentative lors d’une requête authentifiée suivante (six tentatives maximum, bail de deux minutes). Ce mécanisme ne possède pas de tâche planifiée indépendante : sans nouvelle visite après un échec, la tentative attend. Les abonnements expirés sont supprimés ; une correction manuelle ne produit pas une fausse notification d’arrivée. Aucun ancien pointage n’est envoyé à l’activation d’un téléphone. La livraison dépend aussi du réseau, des autorisations et des modes de concentration du téléphone.

## Démarrer en local

Prérequis : Node.js 24 ou ultérieur.

```sh
npm install
npm run dev
```

Sans variables cloud, la version locale écoute sur `127.0.0.1` et conserve les saisies dans `.data/burger-house.sqlite`. Ce dossier n’est jamais envoyé à GitHub ou Vercel. Pour utiliser le backend publié en local, configurer `.env.local` et autoriser temporairement localhost dans Neon Auth.

Les bases SQLite locale, Postgres et D1 sont indépendantes. Les données d’une ancienne installation ne sont pas fusionnées automatiquement. La version Vercel n’accède pas à la base SQLite de votre Mac.

## Installation sur iPhone

Ouvrir l’adresse HTTPS dans Safari, puis **Partager → Sur l’écran d’accueil → Ajouter**. Les instructions figurent également dans les réglages de l’app. Après une première connexion réussie, la dernière vue enregistrée sur cet appareil reste consultable hors connexion. Les nouvelles saisies nécessitent le réseau. La déconnexion efface la copie locale des données du compte.

Le manifeste, les icônes Apple, les zones de sécurité et le service worker sont inclus. Les endpoints API et d’authentification ne sont jamais mis en cache par le service worker. Le cadre mobile bloque le débordement horizontal et le rebond latéral ; les contrôles, grilles et adresses longues s’adaptent à la largeur de l’écran tout en préservant le défilement vertical. À la demande du restaurant, la page conserve une échelle fixe : zoom par pincement et double toucher bloqués sur les appareils tactiles, viewport à 1 et gestes WebKit interceptés. Les champs restent à 16 px minimum pour éviter le zoom automatique à la saisie. Les fonctions de grossissement du système restent gérées par iOS.

## Vérifications

```sh
npm run check
npm test
npm run build
```

Le test d’intégration Postgres nécessite une branche de test séparée, une connexion directe et l’indicateur `BURGER_HOUSE_TEST_DATABASE=1`. Il crée puis retire son propre schéma isolé ; aucune donnée d’exemple n’est insérée dans le restaurant de production.

```sh
node --env-file=.env.database-test --import tsx --test tests/postgres.test.ts tests/staff.test.ts
```

`tests/staff.test.ts` attaque directement les API : séparation des rôles, photo exigée et protégée, stock et températures fermés avant le pointage, identifiant de salarié forcé, rejeu, force brute, tablette déconnectée et règle réseau.

Le dépôt conserve aussi le packaging historique Sites / Cloudflare D1 :

```sh
npm run build:sites
node scripts/check-worker.mjs
```

Cette sortie est distincte du déploiement Next.js sur Vercel. Le workflow GitHub Actions vérifie les tests, TypeScript et les deux compilations.

Le rendu et l’installation sur un iPhone physique restent à vérifier sur l’appareil final ; aucun navigateur de test n’était connecté à la session de réalisation.

Logo : [Burger House](https://bhouse26.fr/template/576_logo.jpg). Typographie système et symboles d’interface SVG originaux. Aucun fichier de police Apple ni fichier SF Symbols n’est redistribué.
