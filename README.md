# Moodle+

Moodle+ se connecte à **votre Moodle**, y compris avec la **double authentification**, récupère tout ce qui a changé et l'affiche dans une interface moderne. Il existe en quatre versions, qui partagent la même interface :

- **Extension Chrome** : sur l'ordinateur, directement dans un onglet du navigateur ;
- **Appli Android** ;
- **web-app** pour iPhone ;
- **application de bureau** pour Mac et Linux.

L'interface est disponible en **français, anglais et hébreu** (en hébreu, elle s'affiche de droite à gauche).

![Nouveautés](docs/nouveautes.png)

## Ce que fait l'application

| | |
|---|---|
| ✨ **Nouveautés** | Un fil, comme une boîte mail, de tout ce qui a été ajouté depuis votre dernière visite : **nouveaux dossiers**, nouveaux fichiers, fichiers mis à jour, nouvelles activités (devoirs, tests…), annonces des enseignants, notes, notifications. Les éléments non lus sont marqués, et vous pouvez filtrer par type. |
| 📅 **Échéances** | Les devoirs et tests à rendre, classés « En retard / Aujourd'hui / Demain / Dans les 7 jours / Plus tard », avec un compte à rebours en couleur. |
| 📚 **Mes cours** | Chaque cours a sa couleur, sa progression, sa moyenne et le nombre de nouveautés. Dans un cours : le contenu par sections (avec un badge **Nouveau**), y compris les consignes, liens et images que l'enseignant place entre les activités et **l'énoncé joint à un devoir**, tous les fichiers dans un tableau triable, les annonces et les notes. |
| 📁 **Tous les fichiers** | Tous les documents de tous vos cours, avec recherche et filtres (PDF, Office, archives…). Ouverture en un clic, ou **« Tout télécharger »** pour récupérer un dossier complet. |
| 🔍 **Recherche** | `Ctrl+K` (ou `⌘K` sur Mac) : recherche instantanée dans les cours, activités, consignes, fichiers et annonces, même avec le clavier en hébreu et sans les accents. |
| 🔔 **Notifications** | Synchronisation automatique (toutes les 30 min par défaut) et notification du bureau quand quelque chose de nouveau apparaît. |
| 🌙 **Thème sombre** | Suit le thème du système, ou forcé en clair / sombre dans les réglages. |

## 🧩 Extension Chrome (ordinateur)

<img src="docs/extension.png" width="720" />

**Installer** (2 minutes, une seule fois) :

1. Téléchargez **https://github.com/david-ceylon/Moodle-extension/releases/download/extension/Moodle-Plus-Chrome.zip** et décompressez-le (clic droit → *Extraire tout*). Rangez le dossier `Moodle-Plus-Chrome` à un endroit où il restera (par ex. *Documents*) : Chrome s'en sert en permanence.
2. Dans Chrome, ouvrez `chrome://extensions` et activez **Mode développeur** (en haut à droite).
3. Cliquez sur **Charger l'extension non empaquetée** et choisissez le dossier `Moodle-Plus-Chrome`.
4. Épinglez Moodle+ dans la barre d'outils (icône 🧩 → 📌). Un clic sur l'icône ouvre Moodle+ dans un onglet.

**Se connecter** : `moodle.jct.ac.il` est pré-rempli. Cliquez **Continuer**, puis **Se connecter**. La page de connexion de votre établissement s'ouvre dans une fenêtre Chrome : mot de passe, puis **2FA**. La fenêtre se ferme toute seule.

L'extension observe la redirection finale `moodlemobile://token=…` grâce à l'API `webRequest` de Chrome, exactement comme l'appli Android. Comme la connexion se fait dans votre Chrome habituel, « se souvenir de cet appareil » pour la 2FA fonctionne. « Ouvrir dans Moodle » ouvre un onglet normal, déjà connecté.

**En arrière-plan, même onglet fermé** (tant que Chrome est ouvert) : l'extension vérifie Moodle toutes les 30 minutes (réglable). Elle affiche le nombre de nouveautés **sur son icône** et envoie des **notifications** : nouveaux dossiers et fichiers, annonces, notes, et rappels d'échéance. Toucher une notification ouvre l'écran concerné. **« Tout télécharger »** range les fichiers dans *Téléchargements/Moodle+/<cours>/*.

**Mettre à jour** : remplacez le contenu du dossier par la nouvelle version, puis cliquez sur ↻ sur la carte Moodle+ dans `chrome://extensions`. Vos données et votre connexion sont conservées, car l'identifiant de l'extension est fixe.

> Pourquoi le « mode développeur » ? Publier sur le Chrome Web Store demande un compte développeur (5 $) et une validation de Google. Le chargement manuel est gratuit et immédiat. L'extension fonctionne aussi dans **Edge**, **Brave** et **Opera** (même procédure, via `edge://extensions`, etc.).

## 🤖 Connecteur Claude (serveur MCP)

Le dossier `server/` contient un petit serveur qui permet à **Claude** (claude.ai et les applis Claude) de lire ton Moodle comme un **connecteur personnalisé** : cours, nouveautés, échéances, annonces, notes.
- Il est en **lecture seule**, protégé par **OAuth avec un mot de passe**, et hébergé sur **Fly.io**.
- Il s'**endort quand personne ne l'utilise**, donc il ne coûte que ses minutes d'activité.
- Le jeton Moodle reste uniquement dans les **secrets Fly.io**. Pour l'obtenir : *Réglages → Connecteur Claude → Copier le jeton Moodle*, dans l'extension ou l'appli.

Installation et déploiement : voir [`server/README.md`](server/README.md).

## 🌍 Langues

**Réglages → Langue** (ou le sélecteur en haut de l'écran de connexion) : **Français**, **English** ou **עברית**. En hébreu, toute l'interface passe de droite à gauche : menu à droite, flèches inversées, dates et durées en hébreu. Les **notifications** et **rappels** sont envoyés dans la langue choisie. Les noms de cours et de fichiers restent tels qu'ils sont sur Moodle.

<img src="docs/hebreu.png" width="720" />

## 🤖 Appli Android (connexion directe, sans ordinateur)

**Télécharger :** ouvrez ce lien **depuis le téléphone** :
https://github.com/david-ceylon/Moodle-extension/releases/download/android/Moodle-Plus.apk

1. Ouvrez le fichier téléchargé. Android demande d'autoriser l'installation depuis le navigateur (« sources inconnues ») : acceptez, une seule fois.
2. Ouvrez Moodle+ : `moodle.jct.ac.il` est pré-rempli. Touchez **Continuer**, puis **Se connecter**.
3. La vraie page de connexion de votre établissement s'ouvre **dans l'appli** (l'adresse du site est visible en haut). Tapez votre mot de passe et **validez la 2FA**.
4. La page se ferme toute seule et vos cours se chargent.

C'est exactement le mécanisme de l'appli officielle Moodle : un navigateur intégré à l'appli intercepte la redirection finale `moodlemobile://token=…`. Il n'y a **aucun serveur intermédiaire** : votre mot de passe va directement de votre téléphone à votre établissement.

### ⬇️ Tout télécharger

Sur la page d'un cours, onglet **Fichiers**, le bouton **Tout télécharger** enregistre tous les fichiers dans **Téléchargements/Moodle+/nom du cours**, avec les dossiers de Moodle. Android s'en charge : le téléchargement continue si vous quittez l'appli ou si le réseau coupe un moment. Un fichier déjà là n'est pas repris, et rien n'est jamais remplacé (`notes (2).pdf`).

### 🔔 Notifications en arrière-plan (même appli fermée)

Environ **toutes les 30 minutes**, Android réveille une petite tâche de Moodle+. Elle interroge Moodle, compare avec ce qu'elle connaissait déjà et vous prévient :

- **nouveau dossier, nouveaux fichiers, fichier mis à jour, nouvelle activité** (une notification par cours, par ex. « 3 nouveautés · INF301 ») ;
- **annonce** d'un enseignant ;
- **nouvelle note** ;
- **rappels d'échéance** : quand il reste moins de 24 h, puis moins de 2 h (au choix : 7 jours, 3 jours, 24 h, 2 h). Un devoir déjà rendu disparaît des échéances Moodle, donc il ne déclenche plus de rappel.

**Toucher une notification ouvre le bon écran** : l'annonce elle-même, le fichier dans son cours, les notes du cours ou les échéances.

Tout se règle dans **Réglages → Notifications**, avec un bouton **Tester une notification** :

- chaque type séparément : nouveaux fichiers et activités, fichiers modifiés, annonces, notes, autres notifications de Moodle, rappels ;
- **note masquée** : la notification dit qu'une note est arrivée, sans l'afficher ;
- **heures calmes** : rien n'arrive pendant la plage choisie (par ex. 22 h – 7 h), tout arrive après. Seule exception : le rappel d'une échéance qui tombe avant la fin (ou dans l'heure qui suit) ;
- **résumé une fois par jour** : les nouveautés arrivent ensemble, vers l'heure choisie. Les rappels d'échéance gardent leur heure.

Ce que vous avez déjà vu dans l'appli entre-temps n'est plus annoncé. Le **son de chaque type** se choisit dans *Paramètres Android → Applis → Moodle+ → Notifications*.

**Par cours** : sur la page d'un cours (ou dans *Choisir les cours suivis*), choisissez *Toutes les notifications*, *Annonces, notes, échéances* ou *Aucune notification*. Dans ce dernier cas, les nouveautés du cours restent dans le fil.

**Choisir les cours suivis** : *Cours → Choisir les cours suivis* (ou *Réglages → Cours suivis*, ou le bouton **Suivi / Suivre** en haut de la page d'un cours). Un cours non suivi ne donne plus ni notification, ni rappel d'échéance, ni nouveauté dans le fil. Il reste consultable, à la fin de *Mes cours*. Les nouveaux cours sont suivis d'office. Si votre session Moodle expire, une notification vous demande de vous reconnecter.

> Android décide de l'heure exacte (au minimum toutes les 15 minutes, souvent un peu plus quand le téléphone dort). Sur certains téléphones (Xiaomi, Samsung, Huawei…), il faut autoriser Moodle+ à fonctionner en arrière-plan : *Paramètres → Applis → Moodle+ → Batterie → Sans restriction*.

Le code de cette tâche est dans `src/runner/background.js`. Il réutilise la même logique que l'appli (détection dans `src/main/sync.js`, notifications dans `src/main/notify.js`), et la tâche a été testée dans un bac à sable qui imite le moteur JavaScript d'Android (`test/runner.test.js`).

Sur **ordinateur**, les mêmes notifications et rappels s'affichent tant que l'application est ouverte, même réduite. Sur la **web-app** (iPhone), seulement quand elle est ouverte.

Chaque modification du code reconstruit l'APK automatiquement (workflow **Android app**). Pour mettre à jour, retéléchargez-le et installez-le par-dessus : vos données sont conservées.

> **Signing:** the published APK is signed only with a private key stored in the GitHub secrets `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_ALIAS`; the **Android app** workflow fails if they are missing. No key is kept in this repository. For a local build, use `gradlew assembleDebug`. Changing the key means uninstalling and reinstalling the app once.

## 📱 Sur iPhone (ou sans installer d'APK) : la web-app

<img src="docs/telephone.png" width="620" />

La même interface existe en **web-app installable** : elle s'ouvre comme une vraie appli depuis l'écran d'accueil, sans App Store ni Play Store.

**Connexion par QR code (pas de 2FA à refaire)** : un simple site web ne peut pas intercepter la connexion Moodle (contrairement à l'appli Android ou à l'ordinateur). C'est donc l'ordinateur, déjà connecté avec la double authentification, qui la lui transmet :

1. Sur l'ordinateur : **Réglages → Connecter mon téléphone**. Un QR code s'affiche.
2. Sur le téléphone : visez le QR code avec l'**appareil photo** et touchez le lien. Moodle+ s'ouvre, déjà connecté.
3. Pour l'avoir comme une appli : **Partager → Sur l'écran d'accueil** (iPhone, Safari) ou **⋮ → Installer l'application** (Android, Chrome).
4. **Sur iPhone seulement** : l'appli de l'écran d'accueil ne partage pas sa mémoire avec Safari, elle demande donc une fois votre lien. Dans Safari : **Réglages → Copier mon lien de connexion**, puis collez-le dans l'appli de l'écran d'accueil.

Ensuite le téléphone parle **directement** à Moodle : l'ordinateur n'a pas besoin de rester allumé. Le jeton est placé après le `#` du lien, donc il n'est jamais envoyé au site qui héberge l'appli. Il reste stocké uniquement dans le téléphone.

> ⚠️ Le QR code et le lien de connexion donnent accès à votre compte Moodle : ne les montrez et ne les envoyez à personne.

<img src="docs/qr-code.png" width="560" />

## 🚀 Déploiement automatique depuis GitHub

Vous n'avez pas besoin de `npm` pour utiliser l'application : **GitHub la construit pour vous**.

### Extension Chrome

Le workflow **Chrome extension** reconstruit l'extension à chaque modification et la publie au lien fixe ci-dessus.

### Application de bureau (Mac, Linux)

Il n'y a pas de version Windows : sur Windows, utilisez l'extension Chrome.

1. Sur GitHub, onglet **Actions** → **Desktop application** → **Run workflow**.
2. Après environ 10 minutes, les installateurs sont dans **Releases** (colonne de droite de la page du dépôt) : `.dmg` pour Mac, `.AppImage` pour Linux.
3. L'application n'est pas signée (une signature coûte environ 100 €/an), donc au premier lancement :
   - **Mac** : clic droit sur l'app → *Ouvrir* → *Ouvrir*.

Pousser un tag (`git tag v1.1.0 && git push --tags`) déclenche aussi la construction.

### Appli téléphone (GitHub Pages)

Le workflow **Appli téléphone** publie la web-app à chaque modification de la branche principale, à l'adresse
`https://david-ceylon.github.io/Moodle-extension/`. À faire **une seule fois** : *Settings → Pages → Source : GitHub Actions*.

> **Dépôt privé ?** GitHub Pages n'est gratuit que pour les dépôts **publics**. Avec un dépôt privé, il faut un compte GitHub Pro. Il y a deux alternatives gratuites :
> - rendre le dépôt public. Il ne contient **aucun secret** : vos identifiants et votre jeton ne sont jamais dans le code ;
> - ou héberger le dossier `dist-web/` sur Netlify ou Cloudflare Pages, reliés au dépôt, puis indiquer la nouvelle adresse dans *Réglages → Adresse de l'appli téléphone*.

## Installation pour développer

Il faut [Node.js](https://nodejs.org) (version 22.12 ou plus récente).

```bash
git clone <ce dépôt>
cd Moodle-extension
npm install
npm start
```

Pour voir l'interface **sans compte**, avec des données fictives :

```bash
npm run demo
```

Pour créer un vrai installateur (`.dmg` ou `.AppImage`) dans le dossier `dist/` :

```bash
npm run dist
```

Pour tester la web-app téléphone sur l'ordinateur (`http://localhost:5173`) :

```bash
npm run web
```

## Comment marche la connexion avec double authentification

<img src="docs/connexion.png" width="420" align="right" />

1. Vous tapez l'adresse de votre Moodle (`moodle.jct.ac.il` est déjà pré-rempli). L'app vérifie le site et affiche son nom et son logo.
2. Vous cliquez sur **Se connecter** : une fenêtre s'ouvre **dans l'application** avec la vraie page de connexion de votre établissement (CAS, Shibboleth, Microsoft, Google…).
3. Vous y tapez votre identifiant et votre mot de passe, puis vous **validez la double authentification** (code SMS, application d'authentification, notification…) dans cette même fenêtre.
4. Quand Moodle a confirmé la connexion, il renvoie un **jeton d'accès**. L'app l'intercepte, ferme la fenêtre et charge vos cours.

C'est exactement le mécanisme de **l'application mobile officielle Moodle** (`admin/tool/mobile/launch.php` → `moodlemobile://token=…`). Conséquences :

- **Votre mot de passe n'est jamais vu ni stocké** par Moodle+ : vous le tapez sur la page officielle.
- Seul le jeton est conservé. Dans l'application de bureau, il est **chiffré** par le trousseau du système (macOS, trousseau Linux) quand celui-ci est disponible.
- Les cookies de votre fournisseur d'identité sont gardés : si votre établissement propose « Se souvenir de cet appareil », la 2FA ne sera pas redemandée à chaque fois. Le bouton **« Oublier cet appareil »** (Réglages) efface tout.
- Quand vous cliquez sur « Ouvrir dans Moodle », la page s'ouvre dans une fenêtre de l'app **déjà connectée** (connexion automatique, comme l'appli mobile).

> **Condition :** votre Moodle doit autoriser l'application mobile Moodle (c'est le cas de la grande majorité des universités). Si l'appli *Moodle* officielle fonctionne sur votre téléphone, Moodle+ fonctionnera aussi.

## Comment les nouveautés sont détectées

Moodle ne fournit pas de liste fiable de « ce qui a été ajouté ». À chaque synchronisation, Moodle+ :

1. récupère via l'API officielle (Web Services) vos cours, leur contenu (sections, activités, fichiers avec leurs dates), les annonces, les notes, les échéances et les notifications ;
2. compare avec la **photo prise à la synchronisation précédente** (enregistrée sur votre ordinateur) ;
3. ajoute au fil tout ce qui est apparu ou a été modifié : un nouveau dossier, un fichier ajouté dans un dossier existant, un fichier remplacé, une nouvelle annonce, une note publiée ou modifiée…

À la toute première connexion, il n'y a pas de photo précédente : l'app affiche donc ce qui date de **moins de 14 jours**.

Pour éviter les fausses nouveautés, un cours que Moodle n'a pas réussi à envoyer garde sa photo précédente, et une activité simplement déplacée ou une vieille annonce qui réapparaît ne sont pas signalées. Un cours, une note ou une activité qui disparaît puis revient n'est pas annoncé une deuxième fois ; seule exception : une activité que l'enseignant a cachée **plus de deux jours**, puis republiée. Si Moodle est en panne ou si vous êtes hors ligne, les dernières données restent affichées, avec l'heure de la dernière synchronisation.

## Structure du code

```
src/
  main/                    processus principal (Node / Electron)
    main.js                fenêtres, synchro automatique, téléchargements, notifications
    auth.js                fenêtre de connexion SSO + 2FA et récupération du jeton
    moodle-client.js       client de l'API Web Services de Moodle
    sync.js                récupération des données + détection des nouveautés
    notify.js              notifications : lesquelles, quand, leur texte, l'écran qu'elles ouvrent
    store.js               stockage local (jeton chiffré)
    demo.js                faux Moodle pour le mode démo
  preload.js               pont sécurisé entre l'interface et le processus principal
  renderer/                interface (Preact + htm, sans compilation), commune ordinateur + téléphone
    index.html, app.js, styles.css   page, état et navigation
    views/                 un fichier par écran (nouveautés, échéances, cours, réglages…)
    components.js, icons.js, tools.js, history.js, catalog.js, env.js   éléments communs aux écrans
    format.js              dates, tailles, noms de cours, sens de lecture, recherche (fonctions sans interface, testées à part)
    i18n.js                traductions (français, anglais, hébreu)
    web-core.js            stockage et synchro communs (web-app, Android, extension)
    web-bridge.js          version téléphone du pont (stockage navigateur, jumelage par QR code)
  web/                     manifeste, icônes et service worker de la web-app
scripts/build-web.js       fabrique la web-app dans dist-web/
.github/workflows/         construction automatique (installateurs + GitHub Pages)
test/
  sync.test.js             tests unitaires (npm test)
  robustness.test.js       pannes, coupures, sessions expirées, cours partiellement reçus…
  notify.test.js           notifications : choix, heures calmes, résumé, rappels, écran ouvert
  android-plugin.test.js   complément du plugin Android (canaux, texte long)
  random.test.js           scénarios tirés au hasard : rien d'oublié, de répété ni d'inventé
  format.test.js           traductions, dates, tailles, liens, recherche
  mock-moodle-server.js    faux serveur Moodle avec connexion + 2FA (code 123456)
  campus.js                grand campus inventé (66 cours, noms en hébreu, un cours de 999 fichiers)
  e2e-ui.js                interface sur ce campus : hébreu, téléphone, tablette, retour en arrière, hors ligne…
  e2e.js                   test de bout en bout de l'app réelle
  e2e-phone.js             ordinateur (2FA) → QR code → téléphone (émulation iPhone)
  e2e-android.js           connexion directe de l'appli Android (navigateur intégré simulé)
  e2e-extension.js         extension Chrome réelle : connexion 2FA, compteur, tâche de fond, téléchargements
  runner.test.js           tâche d'arrière-plan Android dans un bac à sable « QuickJS »
src/runner/                tâche d'arrière-plan Android (notifications, rappels d'échéance)
server/                    serveur MCP pour le connecteur Claude (OAuth, outils en lecture seule)
fly.toml                   déploiement du serveur MCP sur Fly.io (machine en veille automatique)
extension/                 extension Chrome : manifeste, tâche de fond, icônes
scripts/build-extension.js fabrique l'extension dans dist-extension/
scripts/patch-background-runner.js   complète le plugin Android de tâche de fond (lancé par npm install)
android/                   projet Android (Capacitor) : icônes, signature, version
capacitor.config.json      configuration de l'appli Android (interception de moodlemobile://)
```

## Tests

```bash
npm test                     # tests unitaires (détection des nouveautés, client API, jeton…)
xvfb-run -a node test/e2e.js # (Linux sans écran) lance l'app, se connecte au faux Moodle
                             # en passant par la 2FA, et prend des captures dans screenshots/
WEB_DEV=1 node scripts/build-web.js && node test/e2e-ui.js   # interface dans le grand campus inventé
```

Vous pouvez aussi lancer le faux Moodle à la main (`node test/mock-moodle-server.js 8099`) puis vous connecter dans l'app à `http://127.0.0.1:8099` (n'importe quel identifiant, code 2FA `123456`).

Sur GitHub, le workflow **Tests** relance tout cela sur chaque branche (tests unitaires, interface, Android simulé, extension, ordinateur) et vérifie que l'appli Android se construit. Il ne publie rien.

## Données et confidentialité

Tout reste sur vos appareils : dans le dossier de données de l'application sur l'ordinateur, et dans le stockage du navigateur sur le téléphone. L'app ne parle qu'à votre serveur Moodle, sans aucun serveur intermédiaire.

![Thème sombre](docs/sombre.png)
