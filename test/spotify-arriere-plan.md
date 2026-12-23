# Spotify gratuit en arrière-plan

## Mode jeu et file mixte

Ce mode est facultatif. Il faut le site et l’extension Jam 1.7 sur Chrome pour ordinateur. Les personnes qui utilisent Spotify gratuit gardent l’onglet du jam ouvert. Quand elles activent le mode jeu et masquent l’onglet, le prochain titre à charger passe par le document audio de l’extension. Le titre en cours garde son lecteur afin de ne pas interrompre la musique ou une publicité. Le site continue de recevoir les changements de la file en direct. Aucune playlist Spotify n’est créée ni modifiée.

L’[API Offscreen de Chrome](https://developer.chrome.com/docs/extensions/reference/api/offscreen) fournit un document pour la lecture audio avec le motif `AUDIO_PLAYBACK`. Chrome le ferme après 30 secondes sans son. Jam en demande un nouveau à la reprise. Un seul onglet peut utiliser ce lecteur à la fois dans un profil. Le site envoie uniquement des commandes de lecture et les identifiants des morceaux ou albums au lecteur. L’extension ne capture aucun son. La fermeture de l’onglet déconnecte le lecteur.

### Résultats sous Windows

| Essai | Observation |
|---|---|
| Chrome 159, lecteur habituel, passage de *One More Time* à *Get Lucky* | Position bloquée à zéro jusqu’au retour sur l’onglet. |
| Chrome for Testing 151, extension Jam, onglet masqué | *Get Lucky*, *Blinding Lights* et *Digital Love* ont chacun dépassé trois secondes sur le lecteur officiel. Les deux derniers titres ont été ajoutés après le changement d’onglet. Les deux premières transitions ont suivi l’horloge du groupe, la troisième a utilisé **Suivant**. |
| Pause prolongée | Fermeture automatique du document audio, puis reprise sur le titre du groupe sans réafficher le jam. |
| Publicités et titres entiers | Vérification avec des événements simulés uniquement. Aucune validation sur un compte Spotify gratuit connecté. |

Ces tests utilisent les extraits Spotify dans un profil vierge, une sortie audio simulée et un participant Premium fictif dont les titres durent 16 secondes. Le compteur provient des événements du lecteur. Aucun son n’a été enregistré. La progression ne démontre ni l’audibilité sur le PC de l’utilisateur ni la lecture intégrale. Un changement d’onglet ne reproduit pas toutes les conditions d’un jeu en plein écran.

### Vérification

Avec Playwright, son navigateur Chromium et `puppeteer-core` disponibles pour Node, définir `JEU=1` et exécuter `node test/e2e-gratuit.mjs`. Le test ouvre un profil temporaire distinct et nécessite un accès à Spotify. Il vérifie la visibilité de l’onglet, l’identité et la progression des trois pistes, la reprise après une pause et le retour au lecteur habituel. Le test standard sans cette variable reste entièrement simulé.

Pour un essai sur un vrai PC, se connecter d’abord à Spotify dans le même navigateur. Rejoindre depuis **Spotify gratuit**, activer le mode jeu, puis lancer un jeu une fois le premier morceau démarré. Demander à un autre participant d’ajouter deux titres d’albums différents. Vérifier que chacun dépasse 30 secondes, que les annonces passent en entier et que le bon morceau reprend après une pause d’une minute. Si le lecteur ne donne que des extraits, le mode jeu ne pourra pas transformer ces extraits en titres entiers.

Avant une diffusion publique, vérifier les [conditions des widgets Spotify](https://developer.spotify.com/personal/documentation/embeds/terms), en particulier leurs exigences d’affichage. La prise en charge technique par Chrome ne constitue pas une validation par Spotify de cet usage en arrière-plan.

## Utilisation dans Jam sans extension

Dans une recherche Spotify, choisir **Tout ajouter** sur un album. Commencer à la première piste, attendre que le compteur avance, puis passer au jeu. Le lecteur officiel gère lui-même la transition. Jam vérifie le numéro de piste, l’album et l’identifiant du morceau en lecture avant de le conserver. Le suivi habituel corrige ensuite le décalage.

Une arrivée au milieu de l’album, un saut anticipé ou un changement d’ordre peut nécessiter un nouveau chargement. Si la position reste à zéro pendant plus de huit secondes dans un onglet masqué, Jam affiche **en attente du lecteur**. Le retour sur la page permet au navigateur de démarrer. Jam attend le mouvement du compteur avant de se recaler. Une publicité détectée garde la priorité même si les événements du lecteur s’interrompent.

## Mesures

Essais sous Windows avec des profils temporaires déconnectés, sans interface graphique. Les événements du lecteur permettent de vérifier la progression. Le son n’a pas été enregistré. Un autre onglet a effectivement rendu la page `hidden`. Aucun essai ne reproduit le jeu en plein écran sur la machine de la personne concernée.

| Essai | Observation |
|---|---|
| Chrome 159, page visible | Le second extrait progresse avec `loadUri`. |
| Chrome 159, page masquée, `loadUri` ou `loadEntity` | Le cadre se recharge. Le lecteur est prêt mais reste à 0/0 jusqu’au retour sur l’onglet. |
| Chrome 159, deux lecteurs déjà prêts | Le deuxième reste à 0/0 jusqu’au retour. Le site conserve un seul lecteur. |
| Chrome 159, album *Discovery* | Le deuxième extrait atteint 7,4 s avant le retour, sans changement de cadre. |
| Chrome 159, module de Jam et vrai lecteur | Avec une horloge de test adaptée à la durée des extraits, Jam conserve le deuxième morceau. Sa position estimée atteint 9,6 s dans l’onglet masqué. |
| Firefox 152.0.5 | Premier extrait bloqué même au premier plan. Impossible d’en déduire le comportement en arrière-plan. |
| Edge 159 | Le navigateur de test n’a pas démarré. Aucun résultat de lecture. |

Ces mesures ne confirment ni les titres entiers ni les publicités d’un compte gratuit connecté. Le parcours automatisé avec services simulés couvre les publicités, la reprise, la pause et l’ajout de l’album. Un extrait de quinze secondes ne permet pas de suivre un groupe qui écoute chaque titre en entier.

## Ce que documentent les éditeurs

- L’[API du lecteur Spotify](https://developer.spotify.com/personal/documentation/embeds/references/iframe-api) propose `loadEntity`, `loadUri`, `play` et les événements de lecture. Elle ne garantit pas de changement arbitraire de titre sans rechargement. Le rechargement observé peut évoluer.
- [Chromium diffère certains chargements de médias en arrière-plan](https://github.com/chromium/chromium/blob/main/components/no_state_prefetch/renderer/no_state_prefetch_utils.cc). La condition dépend notamment du cadre principal et de l’historique de lecture. Le journal est compatible avec cette explication, sans établir la cause exacte chez Spotify.
- [Chrome peut traiter une fenêtre entièrement couverte comme masquée sous Windows](https://blog.chromium.org/2021/12/chrome-windows-performance-improvements-native-window-occlusion.html). L’[API de visibilité](https://developer.mozilla.org/fr/docs/Web/API/Page_Visibility_API) permet de lire cet état. Une page ne peut pas le forcer à « visible » par cette API. L’allègement des restrictions sur les minuteries pendant l’écoute ne garantit pas le chargement du média suivant.
- [Spotify cite Firefox et Edge parmi les navigateurs compatibles](https://developer.spotify.com/personal/documentation/embeds/tutorials/troubleshooting). La lecture intégrale dans le contexte du jeu reste à tester.

## Rejouer les essais du lecteur seul

Depuis la racine du dépôt, servir uniquement le dossier de tests, par exemple avec Python.

```sh
python -m http.server 4820 --bind 127.0.0.1 --directory test
```

1. Ouvrir [la page de test](http://127.0.0.1:4820/visibilite-spotify.html) dans un navigateur déconnecté de Spotify. Choisir un essai et cliquer sur **Démarrer**. La page appelle Spotify et garde le journal localement.
2. Rester sur l’onglet pour le premier essai. Refaire le même essai en changeant d’onglet dès que le compteur du premier extrait avance, avant dix secondes. Attendre 25 secondes avant de revenir.
3. Vérifier que le journal contient `hidden` au moment de la transition, puis une position positive **du deuxième morceau** encore en `hidden`. Un simple `ready` ou `pause=false` ne suffit pas. Si le premier titre ne progresse pas, l’essai est non concluant.
4. Refaire l’essai **Album** avec le jeu au premier plan. Si le journal reste en `visible`, ce mode d’affichage ne reproduit pas le changement d’onglet.
5. Pour vérifier les titres entiers, utiliser Jam avec un compte gratuit déjà connecté à Spotify dans le même navigateur. Ajouter un album Spotify entier, attendre deux transitions naturelles et laisser les publicités se terminer. Comparer le titre et la position avec un autre participant. Relever le navigateur, sa version, le mode d’affichage du jeu et la durée réellement lue.
