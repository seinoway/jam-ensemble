// Lecteur Apple Music : MusicKit dans la page, ou onglet music.apple.com via l'extension.
import { appleDriver } from './apple-driver.js';
import { appleCommand } from './apple-command.js';
import { steadyTimeout } from './timer.js';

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

export function createAppleDriver({ viaExtension, clockOffset, onStatus }) {
  return appleDriver({ command: viaExtension ? extensionCommand : appleCommand, clockOffset, onStatus, setTimer: steadyTimeout });
}
