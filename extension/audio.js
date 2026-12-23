// Le document audio héberge un seul lecteur. Le script Spotify reste sur la
// page isolée du site et n'a jamais accès aux API de l'extension.
let owner = null;
const allowed = fetch('manifest.json').then((r) => r.json()).then((m) => m.content_scripts[0].matches);
const site = (url) => { const u = new URL(url); return u.protocol + '//' + u.hostname; };
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'jam-audio') return;
  const s = port.sender;
  if (s?.id !== location.hostname || !s.tab || s.frameId !== 0 || !s.origin) {
    port.disconnect();
    return;
  }
  if (owner) { port.postMessage({ type: 'busy' }); port.disconnect(); return; }
  owner = port;
  const frame = document.createElement('iframe');
  frame.allow = 'autoplay; encrypted-media';
  frame.width = 480;
  frame.height = 152;
  const { port1, port2 } = new MessageChannel();
  const release = () => {
    if (owner === port) owner = null;
    port1.close();
    port2.close();
    frame.remove();
  };
  port.onDisconnect.addListener(release);
  port1.onmessage = ({ data }) => { if (owner === port) port.postMessage(data); };
  port.onMessage.addListener((data) => port1.postMessage(data));
  frame.addEventListener('load', () => {
    frame.contentWindow.postMessage({ jam: 'player' }, s.origin, [port2]);
  }, { once: true });
  allowed.then((matches) => {
    if (owner !== port) return;
    if (!matches.some((match) => site(match) === site(s.origin))) { release(); port.disconnect(); return; }
    frame.src = s.origin + '/lecteur-spotify-jeu/' + location.hostname;
    document.body.append(frame);
  }).catch(() => { release(); port.disconnect(); });
});
