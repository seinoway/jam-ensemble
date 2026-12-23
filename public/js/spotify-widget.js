// Page à part pour le lecteur officiel de Spotify : son script exige des droits
// (« unsafe-eval ») que la page du jam n'accorde à personne.
window.spotifyApi = new Promise((resolve, reject) => {
  window.onSpotifyIframeApiReady = resolve;
  const script = Object.assign(document.createElement('script'), { src: 'https://open.spotify.com/embed/iframe-api/v1', async: true });
  script.onerror = () => reject(new Error('bloqué'));
  document.head.append(script);
});
window.spotifyApi.catch(() => {}); // signalé par la page du jam

// Seule la variante intégrée à l'extension reçoit des commandes. Le canal ne
// transporte que des identifiants de morceaux et des états de lecture.
const game = /^\/lecteur-spotify-jeu\/([a-p]{32})$/.exec(location.pathname);
if (game) window.addEventListener('message', function connect(e) {
  if (e.source !== parent || e.origin !== 'chrome-extension://' + game[1] ||
      e.data?.jam !== 'player' || !e.ports[0]) return;
  window.removeEventListener('message', connect);
  const port = e.ports[0];
  const error = () => port.postMessage({ type: 'error' });
  let player;
  window.spotifyApi.then((api) => {
    port.onmessage = ({ data }) => {
      const { type, value } = data ?? {};
      if (type === 'loadUri' && typeof value === 'string' && /^spotify:(track|album):[a-zA-Z0-9]{22}$/.test(value)) {
        if (player) return player.loadUri(value);
        api.createController(document.getElementById('slot'), { uri: value, width: '100%', height: 152 }, (c) => {
          player = c;
          c.addListener('ready', () => port.postMessage({ type: 'ready' }));
          c.addListener('playback_update', ({ data: d }) => {
            const { playingURI, isPaused, isBuffering, duration, position } = d;
            port.postMessage({ type: 'playback_update', data: { playingURI, isPaused, isBuffering, duration, position } });
          });
          const frame = document.querySelector('iframe');
          if (frame) frame.loading = 'eager';
        });
      } else if (player && ['play', 'resume', 'pause'].includes(type)) player[type]();
      else if (player && type === 'seek' && Number.isFinite(value) && value >= 0) player.seek(value);
      else error();
    };
  }, error);
});
