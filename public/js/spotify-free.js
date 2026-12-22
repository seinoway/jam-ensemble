// Spotify sans Premium : le lecteur officiel de Spotify (« Embed »), affiché dans la page
// et commandé par son API publique. Il passe ses pubs : on attend qu'elles se terminent,
// sans jamais les couper, puis on remet la personne au même endroit que les autres.
import { SyncDriver, SyncError } from './sync-driver.js';
import { steadyTimeout } from './timer.js';

const SHORT_MS = 65000; // une pub ou un extrait dure moins que ça
const LOAD_MS = 20000; // un ordinateur lent met du temps à ouvrir le lecteur
const LOST_MS = 60000; // plus aucune nouvelle : le navigateur a arrêté le lecteur
const wait = (ms) => new Promise((r) => steadyTimeout(r, ms));

// Le lecteur vit dans sa propre page, /lecteur-spotify, affichée dans `box`.
async function openWidget(box) {
  const frame = Object.assign(document.createElement('iframe'), { src: '/lecteur-spotify', title: 'Lecteur Spotify', allow: 'autoplay; encrypted-media; clipboard-write; fullscreen; picture-in-picture' });
  const loaded = new Promise((resolve) => { frame.onload = resolve; });
  box.replaceChildren(frame);
  try {
    await Promise.race([loaded, wait(LOAD_MS)]);
    const api = await Promise.race([frame.contentWindow.spotifyApi, wait(LOAD_MS)]);
    if (!api) throw new Error('délai');
    return { api, slot: frame.contentDocument.getElementById('slot') };
  } catch {
    throw new SyncError('error', 'Le lecteur Spotify ne se charge pas. Un bloqueur de pub l’arrête peut-être.');
  }
}

export class FreeBackend {
  #box; #offset; #load; #now; #hidden;
  #player = null;
  #track = null;
  #last = null; // dernier état annoncé par le lecteur, et son heure
  #held = null; // 'ad' : une pub passe ; 'preview' : Spotify ne donne qu'un extrait
  #full = false; // un titre entier est déjà passé : ce compte n'est donc pas limité aux extraits
  #ready = null;
  #playAt = 0;
  #moved = false; // le son a vraiment démarré depuis le dernier départ

  constructor(box, clockOffset, { load = openWidget, now = Date.now, hidden = () => globalThis.document?.hidden } = {}) {
    this.#box = box;
    this.#offset = clockOffset;
    this.#load = load;
    this.#now = now;
    this.#hidden = hidden;
  }

  #onUpdate({ playingURI: uri = '', isPaused, isBuffering, duration = 0, position = 0 }) {
    this.#last = { uri, isPaused, isBuffering, duration, position, at: this.#now() };
    if (!duration || !this.#track) return; // chargement
    if (position > 0 && !isPaused) this.#moved = true;
    const other = uri && !uri.startsWith('spotify:track:');
    const short = duration <= SHORT_MS && duration < this.#track.durationMs * 0.6;
    if (other || (short && (this.#full || !uri))) this.#held = 'ad';
    else if (short) this.#held = 'preview';
    else { this.#held = null; this.#full = true; }
  }

  // Charger un autre titre couperait la pub : on refuse tant qu'elle passe.
  #respectAd() {
    if (this.#held !== 'ad') return;
    if (this.#now() - this.#last.at > 10000 && !this.#last.isPaused) { this.#held = null; return; } // plus de nouvelles
    if (this.#last.isPaused) this.#player.resume();
    throw new SyncError('ad');
  }

  async prepare(track) {
    const { uri } = track.spotify;
    if (this.#track?.spotify.uri === uri && this.#ready) return this.#ready;
    this.#respectAd();
    this.#track = track;
    this.#last = this.#held = null;
    const ready = this.#open(uri);
    this.#ready = ready;
    try { await ready; } catch (e) { if (this.#ready === ready) this.#ready = this.#track = null; throw e; }
  }

  async #open(uri) {
    let opened = null;
    if (!this.#player) opened = await this.#load(this.#box);
    const ready = new Promise((resolve) => { this.onReady = resolve; });
    if (!opened) this.#player.loadUri(uri);
    else {
      const root = opened.slot.parentNode;
      await new Promise((resolve) => opened.api.createController(opened.slot, { uri, width: '100%', height: 152 }, (player) => {
        this.#player = player;
        player.addListener('ready', () => this.onReady?.());
        player.addListener('playback_update', (e) => this.#onUpdate(e.data));
        resolve();
      }));
      // Sinon le navigateur attendrait que le lecteur soit à l'écran pour changer de titre.
      const frame = root.querySelector('iframe');
      if (frame) frame.loading = 'eager';
    }
    await Promise.race([ready, wait(LOAD_MS).then(() => { throw new SyncError('error', 'Le lecteur Spotify met trop de temps à répondre.'); })]);
  }

  async start(track, positionMs) {
    const asked = this.#now();
    const again = this.#track?.spotify.uri === track.spotify.uri && this.#last?.position > 0;
    await this.prepare(track);
    this.#respectAd();
    this.#moved = false;
    this.#playAt = this.#now();
    this.#player.play();
    if (positionMs <= 300 && !again) return;
    for (let i = 0; i < 15 && !this.#moved; i++) await wait(200);
    if (this.#moved && !this.#held) await this.seek(positionMs + this.#now() - asked);
  }

  async pause() { if (this.#last && !this.#last.isPaused) this.#player?.pause(); }
  async seek(positionMs) { if (!this.#held) this.#player.seek(positionMs / 1000); }

  async read() {
    const now = this.#now();
    const l = this.#last;
    const at = now + this.#offset();
    if (this.#held) return { held: this.#held, at };
    // Spotify recharge son lecteur à chaque titre, et le navigateur ne lance pas un lecteur
    // neuf dans une page cachée (jeu en plein écran, autre onglet) : il attend qu'on revienne.
    if (!this.#moved && this.#hidden() && now - this.#playAt > 5000) return { held: 'hidden', at };
    const age = l ? now - l.at : 0;
    const ended = Boolean(l?.duration) && l.position >= l.duration;
    const playing = Boolean(l) && !l.isPaused;
    if (playing && !ended && age > LOST_MS) {
      this.destroy();
      throw new SyncError('stalled', 'Le lecteur Spotify s’est arrêté, on le relance.');
    }
    // Sans clic dans la page, le navigateur refuse le son : le lecteur ne démarre jamais.
    // Après un clic, c'est plutôt l'ordinateur qui est lent : on patiente davantage.
    const refused = !this.#moved && now - this.#playAt > (globalThis.navigator?.userActivation?.hasBeenActive ? 20000 : 8000);
    return {
      active: true,
      playing: playing && !refused,
      buffering: !refused && (l ? playing && (l.isBuffering || !this.#moved || ended || age > 3500) : true),
      sameTrack: true,
      positionMs: l ? l.position + (playing ? age : 0) : 0,
      precisionMs: 100,
      at,
    };
  }

  destroy() {
    this.#player?.destroy();
    this.#player = this.#track = this.#ready = this.#last = this.#held = null;
    this.#box.replaceChildren();
  }
}

export function createFreeDriver({ box, clockOffset, onStatus }) {
  const backend = new FreeBackend(box, clockOffset);
  const driver = new SyncDriver({
    service: 'spotify', backend, onStatus, setTimer: steadyTimeout,
    now: () => Date.now() + clockOffset(),
    latencyMs: 400, toleranceMs: 350, settleMs: 2200, pollMs: 3000, retryMs: 1500,
    refused: new SyncError('gesture', 'Le navigateur attend un clic avant de lancer le son.'),
  });
  const stop = driver.stop.bind(driver);
  driver.stop = () => { const done = stop(); backend.destroy(); return done; };
  return driver;
}
