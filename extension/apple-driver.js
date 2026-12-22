// Lecteur Apple Music synchronisé, commun à la page du jam et à l'extension.
import { SyncDriver, SyncError } from './sync-driver.js';

const MESSAGES = {
  'no-tab': 'Ouvre Apple Music dans un onglet et garde-le ouvert.',
  'not-ready': 'Apple Music charge encore, patiente un instant.',
  'signed-out': 'Connecte-toi à ton compte dans l’onglet Apple Music.',
  'not-approved': 'Ton extension Jam est ancienne : réinstalle-la depuis ce site.',
  gesture: 'Le navigateur bloque le son : clique sur « Activer le son ».',
};

// `command(cmd, args)` parle au lecteur. `clockOffset()` : écart entre
// l'horloge de cet appareil et celle du serveur.
export function appleDriver({ command, clockOffset, onStatus, setTimer }) {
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
    service: 'apple', backend, onStatus, setTimer,
    now: () => Date.now() + clockOffset(),
    latencyMs: 200, toleranceMs: 300, settleMs: 1500, pollMs: 3000,
  });
}
