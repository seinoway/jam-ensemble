// Même interface que le lecteur local. Le son reste dans le lecteur officiel.
export function backgroundPlayer(box) {
  const status = document.createElement('span');
  const link = document.createElement('a');
  link.textContent = 'Ouvrir sur Spotify';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.hidden = true;
  box.replaceChildren(status, link);
  const { port1, port2 } = new MessageChannel();
  const events = new Map();
  const send = (type, value) => port1.postMessage({ type, value });
  const player = {
    closed: false,
    addListener: (name, fn) => events.set(name, fn),
    loadUri(uri) {
      status.textContent = 'Chargement dans l’extension…';
      link.hidden = true;
      send('loadUri', uri);
    },
    play: () => send('play'),
    resume: () => send('resume'),
    pause: () => send('pause'),
    seek: (seconds) => send('seek', seconds),
    destroy() {
      if (player.closed) return;
      player.closed = true;
      send('destroy');
      port1.close();
    },
  };
  port1.onmessage = ({ data }) => {
    if (player.closed) return;
    if (['closed', 'error', 'busy'].includes(data?.type)) {
      status.textContent = 'Lecteur en arrière-plan arrêté.';
      link.hidden = true;
      player.destroy();
      events.get('closed')?.(data.type);
      return;
    }
    if (data?.type === 'playback_update') {
      const { playingURI, position, isPaused } = data.data;
      const id = /^spotify:track:([a-zA-Z0-9]{22})$/.exec(playingURI)?.[1];
      link.hidden = !id;
      if (id) link.href = 'https://open.spotify.com/track/' + id;
      const seconds = Math.floor((position || 0) / 1000);
      status.textContent = (isPaused ? 'En pause' : 'Lecteur de l’extension') + ' · ' +
        Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    }
    events.get(data?.type)?.(data);
  };
  window.postMessage({ jam: 'audio' }, location.origin, [port2]);
  return player;
}
