# Spotify gratuit en arrière-plan

## Utilisation dans Jam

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
