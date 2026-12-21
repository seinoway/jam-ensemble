# Jam

Écouter la même musique en même temps, entre Spotify et Apple Music. Chacun écoute avec son propre abonnement ; l'app ne diffuse aucun son, elle synchronise les lecteurs.

**Tout est gratuit**, en plus des abonnements que vous avez déjà.

| Qui | Ce qu'il faut |
|---|---|
| Amis Spotify | Spotify **Premium** (téléphone ou ordinateur) |
| Toi, Apple Music | Un abonnement, et un **ordinateur** avec Chrome, Edge ou Brave |

## Installation (une seule fois)

### 1. Mettre l'app en ligne

1. Sur [render.com](https://render.com), crée un compte gratuit, puis **New > Blueprint** et choisis ce dépôt.
2. Laisse `SPOTIFY_CLIENT_ID` vide pour l'instant, ou mets `a-remplir`. Note l'adresse obtenue, du type `https://jam-ensemble.onrender.com`.

### 2. Créer l'app Spotify (par un ami qui a Premium)

Spotify exige que le propriétaire de l'app soit Premium : c'est donc à un de tes amis de le faire.

1. Sur [developer.spotify.com/dashboard](https://developer.spotify.com/dashboard), **Create app**.
2. **Redirect URI** : `https://jam-ensemble.onrender.com/auth/spotify/callback` (exactement, sans `/` à la fin).
3. Coche **Web API** et enregistre.
4. Dans **User Management**, ajoute le nom et l'e-mail Spotify de l'autre ami (5 personnes maximum).
5. Copie le **Client ID** et colle-le dans Render : **Environment > SPOTIFY_CLIENT_ID**. Le Client Secret ne sert pas : ne le partage pas.

### 3. Installer l'extension Apple Music (toi)

1. Télécharge ce dépôt (**Code > Download ZIP**) et décompresse-le.
2. Ouvre `chrome://extensions` et active le **Mode développeur**.
3. **Charger l'extension non empaquetée**, puis choisis le dossier `extension`.
4. Une fois ton jam ouvert, clique sur l'icône de l'extension Jam (menu puzzle en haut à droite) pour autoriser ton site. Elle refuse tous les autres.
5. Connecte-toi sur [music.apple.com](https://music.apple.com) et laisse l'onglet ouvert.

L'extension marche seulement sur `jam-ensemble.onrender.com` et `127.0.0.1`. Pour une autre adresse, remplace-la dans `matches` de `extension/manifest.json`.

## Utilisation

1. Ouvre l'adresse, crée un jam et choisis **Apple Music**.
2. Clique **Inviter** et envoie le lien à tes amis. Ils choisissent **Spotify** et se connectent.
3. Chacun ouvre son app Spotify et lance un titre une seconde, pour qu'elle soit visible.
4. Cherchez un titre, ou collez un lien Spotify ou Apple Music. Tout le monde peut ajouter, passer, mettre en pause.

Tes amis peuvent verrouiller leur téléphone. Toi, garde les deux onglets ouverts (le jam et Apple Music).

## En cas de souci

| Message | Solution |
|---|---|
| Son bloqué | Appuie une fois sur lecture dans l'onglet Apple Music, puis « Activer le son » |
| À autoriser | Cliquer sur l'icône de l'extension Jam pendant que la page du jam est affichée |
| Spotify fermé | Ouvrir l'app Spotify et lancer un titre une seconde ; l'app réessaie seule |
| Non autorisé | Ajouter le compte dans **User Management** (étape 2.4) |
| `INVALID_CLIENT: Invalid redirect URI` | L'adresse de retour ne correspond pas exactement |
| Introuvable sur… | Le titre n'existe pas sur ce service : il est muet pour les personnes concernées |
| Léger décalage | « Régler le décalage », utile avec une enceinte Bluetooth |

## Sécurité

- L'app ne voit aucun mot de passe. L'autorisation Spotify, limitée à la lecture, reste en mémoire et est effacée quand on clique **Quitter**, à la sortie du jam ou au redémarrage du serveur. Pour la retirer côté Spotify : [spotify.com/account/apps](https://www.spotify.com/account/apps).
- Toute personne qui a le lien du jam peut y entrer et changer la musique : ne le publie pas. En cas d'intrus, le créateur clique **Exclure** : le lien change et l'ancien ne marche plus.
- Active la double authentification sur GitHub et Render : qui contrôle ces comptes contrôle l'app.
- `node --test test/security.test.js` rejoue les attaques contre un serveur local.

## À savoir

- Le premier chargement peut être lent si l'hébergement gratuit s'est mis en veille. Un redémarrage du serveur efface les jams et demande de reconnecter Spotify.
- L'extension pilote le site Apple Music ouvert dans ton navigateur. Ce n'est pas une méthode officielle : une mise à jour du site peut la casser.
- Les règles développeur de Spotify encadrent ce type d'app. Garde-la pour un usage privé entre amis.
- iPhone côté Apple Music : possible seulement avec un compte Apple Developer payant (voir `.env.example`).

## Développement

Essai sur ton ordinateur, avec `http://127.0.0.1:3000/auth/spotify/callback` comme adresse de retour :

```bash
npm install && cp .env.example .env && npm start
```

Tests : `npm test`, et `node test/e2e.mjs` pour un jam complet avec de faux services (Playwright requis).
