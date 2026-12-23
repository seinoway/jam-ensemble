# Jam

Écouter la même musique en même temps, entre Spotify et Apple Music. Chacun écoute avec son propre abonnement ; l'app ne diffuse aucun son, elle synchronise les lecteurs.

**Tout est gratuit**, en plus des abonnements que vous avez déjà.

| Qui | Ce qu'il faut |
|---|---|
| Amis Spotify Premium | Téléphone ou ordinateur |
| Amis Spotify gratuit | Un **ordinateur**, de préférence avec Chrome, connecté sur open.spotify.com |
| Toi, Apple Music | Un abonnement, et un **ordinateur** avec Chrome, Edge ou Brave |

## Installation (une seule fois)

### 1. Mettre l'app en ligne

1. Sur [render.com](https://render.com), crée un compte gratuit, puis **New > Blueprint** et choisis ce dépôt.
2. Laisse `SPOTIFY_CLIENT_ID` vide pour l'instant, ou mets `a-remplir`. Note l'adresse obtenue, du type `https://jam-ensemble.onrender.com`.

### 2. Activer Spotify (par un ami qui a Premium)

Spotify exige que le propriétaire de l'accès soit Premium. Envoie à ton ami le guide illustré du site : `https://jam-ensemble.onrender.com/aide-spotify`. Il te renvoie un **Client ID**.

Colle-le dans Render : **Environment > SPOTIFY_CLIENT_ID**, puis enregistre.

### 3. Installer l'extension Apple Music (toi)

Sur ton ordinateur, ouvre le site et clique **Apple Music** : l'installation est guidée à l'écran. L'extension téléchargée ne marche que pour ton site.

## Utilisation

1. Ouvre le site, clique **Apple Music** : ton jam est créé.
2. Clique **Inviter** et envoie le lien. Tes amis touchent **Spotify** et acceptent.
3. Ajoutez des titres : par recherche, par lien, ou depuis **Récents**, **Mes titres**, **Playlists** et **En cours** (le titre lancé dans ton app). Dans **Playlists**, **Tout ajouter** met la playlist entière à la suite (200 titres au plus) ; un titre ajouté à la main passe avant elle. La recherche propose aussi des albums : ouvre-les pour choisir des titres, ou **Tout ajouter**. Pour changer l'ordre de la file : glisser un titre par ses points, à gauche, ou utiliser les flèches. Si Spotify n'est pas détecté, il suffit de l'ouvrir et d'y lancer un titre.

**Spotify gratuit :** le son sort du lecteur officiel de Spotify, affiché dans la page du jam, qui doit rester ouverte. Les pubs passent en entier, sans arrêter les autres ; la personne est ensuite remise au bon endroit. Pour retrouver les titres, il faut qu'au moins une personne du jam ait connecté un compte Spotify.

Tes amis Premium peuvent verrouiller leur téléphone. Toi, garde les deux onglets ouverts (le jam et Apple Music).

### Spotify gratuit en arrière-plan

Sur ordinateur, ouvre **Spotify gratuit**. Pour une file qui mélange plusieurs albums, clique sur **Activer le mode jeu** avant de passer au jeu. Garde l’onglet du jam ouvert. Au prochain chargement d’un titre avec l’onglet masqué, l’extension Jam utilise le lecteur officiel en arrière-plan. Les amis peuvent continuer à ajouter des titres. Rien ne s’affiche par-dessus le jeu.

Ce mode expérimental nécessite la version 1.7 de l’extension Jam et la version correspondante du site. Si le bouton manque, ouvre **Écouter pendant un jeu en plein écran** pour installer ou mettre à jour l’extension Chrome. Le choix reste enregistré dans le navigateur. Pour le désactiver, clique sur **Mode jeu activé**. Le retour au lecteur habituel se fait au prochain chargement de titre.

Sans extension, le navigateur peut attendre le retour sur l’onglet pour démarrer un titre différent. Pour écouter un album dans l’ordre, choisis **Tout ajouter** sur un album Spotify et démarre à la première piste.

Les essais avec Spotify ont porté sur des extraits. Les titres entiers et les publicités restent à vérifier avec un compte gratuit connecté. Voir les [résultats du mode jeu](test/spotify-arriere-plan.md#mode-jeu-et-file-mixte).

### Écouter depuis l’extension avec Premium ou Apple Music

Clique sur l’icône Jam du navigateur, colle le code ou le lien d’invitation, puis clique sur **Rejoindre**. Avec Apple Music, seul son onglet doit rester ouvert. Avec Spotify Premium, connecte ton compte dans l’onglet qui s’ouvre. Le son sort ensuite de ton app Spotify. Pour ajouter des titres, passe par le site.

## En cas de souci

| Message | Solution |
|---|---|
| Son bloqué | Appuie une fois sur lecture dans l'onglet Apple Music, puis « Activer le son » |
| En attente du lecteur | Rends l’onglet du jam visible quelques secondes. Dès que Spotify démarre, Jam mesure le décalage et te recale sur le groupe. |
| Doit ouvrir Spotify | Ouvrir l'app Spotify et lancer un titre une seconde ; l'app réessaie seule |
| « Contenu faisant l'objet d'une restriction » | Cliquer sur l'icône Jam du navigateur, puis « Un titre explicite est bloqué ? » : l'extension demande à Apple la cause exacte. Le réglage du site (music.apple.com, **Réglages** > **Contrôle parental**) est distinct de celui de l'app |
| Extrait seulement (Spotify gratuit) | Se connecter sur open.spotify.com dans le même navigateur, puis revenir. Sinon, essayer avec Chrome |
| Non autorisé | Ajouter le compte dans **User Management** (voir le guide `/aide-spotify`) |
| `INVALID_CLIENT: Invalid redirect URI` | L'adresse de retour ne correspond pas exactement |
| Introuvable sur… | Le titre n'existe pas sur ce service : il est muet pour les personnes concernées |
| Léger décalage | **Options > Décalage du son**, utile avec une enceinte Bluetooth |

## Sécurité

- L'app ne voit aucun mot de passe. L'autorisation Spotify permet de piloter la lecture et de consulter les titres et playlists, sans rien y modifier. Chacun ne voit que sa propre bibliothèque. Elle reste en mémoire et est effacée quand on clique **Quitter**, à la sortie du jam ou au redémarrage du serveur. Pour la retirer côté Spotify : [spotify.com/account/apps](https://www.spotify.com/account/apps).
- Toute personne qui a le lien du jam peut y entrer et changer la musique : ne le publie pas. En cas d'intrus, le créateur l'exclut dans **Options** : le lien change et l'ancien ne marche plus.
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

`node test/e2e-gratuit.mjs` vérifie le lecteur gratuit avec des services simulés. Pour comparer les navigateurs avec Spotify, voir les [essais en arrière-plan](test/spotify-arriere-plan.md).
