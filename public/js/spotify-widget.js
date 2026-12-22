// Page à part pour le lecteur officiel de Spotify : son script exige des droits
// (« unsafe-eval ») que la page du jam n'accorde à personne.
window.spotifyApi = new Promise((resolve, reject) => {
  window.onSpotifyIframeApiReady = resolve;
  const script = Object.assign(document.createElement('script'), { src: 'https://open.spotify.com/embed/iframe-api/v1', async: true });
  script.onerror = () => reject(new Error('bloqué'));
  document.head.append(script);
});
window.spotifyApi.catch(() => {}); // signalé par la page du jam
