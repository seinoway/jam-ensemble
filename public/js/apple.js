// Lecteur Apple Music : MusicKit dans la page, ou onglet music.apple.com via l'extension.
import { SyncDriver, SyncError } from './sync-driver.js';
import { appleCommand } from './apple-command.js';
import { steadyTimeout } from './timer.js';

const MESSAGES = {
  'no-tab': 'Ouvre Apple Music dans un onglet et garde-le ouvert.',
  'not-ready': 'Apple Music charge encore, patiente un instant.',
  'signed-out': 'Connecte-toi à ton compte dans l’onglet Apple Music.',
  'not-approved': 'Clique sur l’icône de l’extension Jam, en haut à droite du navigateur, pour autoriser ce site.',
  gesture: 'Le navigateur bloque le son : clique sur « Activer le son ».',
};

export const hasExtension = () => Boolean(document.documentElement.dataset.jamExtension);

const replies = new Map();
let nextId = 1;
window.addEventListener('message', (e) => {
  if (e.source !== window || e.origin !== location.origin || e.data?.jam !== 'reply') return;
  replies.get(e.data.id)?.(e.data.result);
  replies.delete(e.data.id);
});

export function extensionCommand(cmd, args) {
  return new Promise((resolve) => {
    const id = nextId++;
    replies.set(id, resolve);
    window.postMessage({ jam: 'command', id, cmd, args }, location.origin);
    setTimeout(() => { if (replies.delete(id)) resolve({ error: 'error', message: 'L’extension ne répond pas.' }); }, 25000);
  });
}

let musicKit = null;
export function loadMusicKit(token) {
  musicKit ??= new Promise((resolve, reject) => {
    const ready = () => window.MusicKit.configure({ developerToken: token, app: { name: 'Jam', build: '1.0' } }).then(resolve, reject);
    document.addEventListener('musickitloaded', ready, { once: true });
    const s = document.createElement('script');
    s.src = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';
    s.async = true;
    s.onerror = () => { musicKit = null; reject(new Error('Impossible de charger Apple Music.')); };
    document.head.append(s);
  });
  return musicKit;
}

// `clockOffset()` : écart entre l'horloge de cet appareil et celle du serveur.
export function createAppleDriver({ viaExtension, clockOffset, onStatus }) {
  const command = viaExtension ? extensionCommand : appleCommand;
  let track = null;
  const call = async (cmd, args = {}) => {
    const r = await command(cmd, args);
    if (r?.error) throw new SyncError(r.error, MESSAGES[r.error] ?? r.message);
    return r;
  };
  const backend = {
    prepare: (t) => { track = t; return call('prepare', { id: t.apple.id }); },
    start: (t, positionMs) => { track = t; return call('start', { id: t.apple.id, positionMs, at: Date.now() }); },
    pause: () => call('pause'),
    seek: (positionMs) => call('seek', { positionMs, at: Date.now() }),
    read: async () => {
      const r = await call('read', { id: track.apple.id });
      return { ...r, at: r.at + clockOffset() };
    },
  };
  return new SyncDriver({
    service: 'apple', backend, onStatus, setTimer: steadyTimeout,
    now: () => Date.now() + clockOffset(),
    latencyMs: 200, toleranceMs: 300, settleMs: 1500, pollMs: 3000,
  });
}
