// Spotify sans Premium : le lecteur officiel de Spotify (« Embed »), affiché dans la page
// et commandé par son API publique. Il passe ses pubs : on attend qu'elles se terminent,
// sans jamais les couper, puis on remet la personne au même endroit que les autres.
import { SyncDriver, SyncError } from './sync-driver.js';
import { steadyTimeout } from './timer.js';
import { backgroundPlayer } from './spotify-background.js';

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
  #pauseAfterAd = false;
  #full = false; // un titre entier est déjà passé : ce compte n'est donc pas limité aux extraits
  #ready = null;
  #playAt = 0;
  #moved = false; // le son a vraiment démarré depuis le dernier départ
  #waiting = false;
  #album = null;
  #continuing = false;
  #useBackground; #makeBackground; #background = false;

  constructor(box, clockOffset, {
    load = openWidget, now = Date.now, hidden = () => document.hidden,
    useBackground = () => false, makeBackground = backgroundPlayer,
  } = {}) {
    this.#box = box;
    this.#offset = clockOffset;
    this.#load = load;
    this.#now = now;
    this.#hidden = hidden;
    this.#useBackground = useBackground;
    this.#makeBackground = makeBackground;
  }

  #onUpdate({ playingURI: uri = '', isPaused, isBuffering, duration = 0, position = 0 }) {
    this.#last = { uri, isPaused, isBuffering, duration, position, at: this.#now() };
    if (!duration || !this.#track) return; // chargement
    if (position > 0 && !isPaused) this.#moved = true;
    const other = uri && !uri.startsWith('spotify:track:');
    // Au changement de piste, la durée de la précédente n'est plus une référence.
    const nextInAlbum = this.#album && uri && uri !== this.#track.spotify.uri && !other;
    if (nextInAlbum && this.#held === 'preview') return;
    const short = !nextInAlbum && duration <= SHORT_MS && duration < this.#track.durationMs * 0.6;
    if (other || (short && (this.#full || !uri))) this.#held = 'ad';
    else if (short) this.#held = 'preview';
    else { this.#held = null; this.#full = true; }
    if (this.#pauseAfterAd && this.#held !== 'ad') {
      this.#pauseAfterAd = false;
      if (!isPaused) this.#player.pause();
    }
  }

  // Le lecteur donne des nouvelles chaque seconde. Bien après la fin prévue de la pub, ou
  // une minute au milieu d'un titre, il est planté : il faudra le rouvrir.
  #lost() {
    const l = this.#last;
    if (!l || l.isPaused || (!this.#moved && this.#held !== 'ad') || this.#held === 'preview') return false;
    const left = Math.max(0, l.duration - l.position);
    if (this.#held !== 'ad') return left > 0 && this.#now() - l.at > LOST_MS; // sinon : titre terminé
    return this.#now() - l.at > LOST_MS + left;
  }

  // Charger un autre titre couperait la pub : on refuse tant qu'elle passe.
  #respectAd() {
    if (this.#held !== 'ad') return;
    if (this.#player?.closed) { this.#held = null; return; }
    if (this.#lost()) { this.destroy(); return; }
    if (this.#last.isPaused) this.#player.resume();
    throw new SyncError('ad');
  }

  // Spotify peut enchaîner tout seul dans un album, même onglet masqué.
  // Le serveur peut annoncer la piste suivante un peu avant le lecteur.
  async #continued(track) {
    const { uri, albumUri, albumIndex } = track.spotify;
    if (this.#album !== albumUri || albumIndex !== this.#track.spotify.albumIndex + 1) return false;
    for (let remaining = 1500; ; remaining -= 150) {
      if (!this.#player) throw new SyncError('error', 'Le lecteur a été fermé.');
      this.#respectAd();
      const l = this.#last;
      if (!l || l.isPaused || !l.duration || this.#held === 'preview') return false;
      if (l.uri === uri) return true;
      if (l.uri !== this.#track.spotify.uri || l.duration - l.position > 3000 || remaining <= 0) return false;
      await wait(150);
    }
  }

  async prepare(track) {
    const { uri, albumUri, albumIndex } = track.spotify;
    // Une pub sans nouvelles peut avoir invalidé le lecteur du même morceau.
    this.#respectAd();
    if (this.#track?.spotify.uri === uri && this.#ready && !this.#player?.closed) return this.#ready;
    this.#continuing = Boolean(this.#album) && !this.#player?.closed && await this.#continued(track);
    this.#respectAd();
    this.#track = track;
    if (this.#continuing) return;
    await this.#loadTrack(track.fromList && albumIndex === 0 ? albumUri : null);
  }

  async #loadTrack(album) {
    this.#last = this.#held = null;
    this.#album = album;
    const ready = this.#open(album || this.#track.spotify.uri);
    this.#ready = ready;
    try { await ready; } catch (e) {
      if (this.#ready === ready) {
        this.#ready = this.#track = this.#album = null;
        if (this.#background) { this.#player?.destroy(); this.#player = null; }
      }
      throw e;
    }
  }

  async #open(uri) {
    // Changer de lecteur uniquement au chargement d'un titre, jamais pendant
    // la lecture ou une publicité. Chrome peut le fermer pendant une pause.
    const background = this.#useBackground() && this.#hidden();
    if (this.#background !== background || this.#player?.closed) {
      this.#player?.destroy();
      this.#player = null;
      this.#box.replaceChildren();
      this.#background = background;
    }
    let opened = null;
    if (!this.#player && !background) opened = await this.#load(this.#box);
    const ready = new Promise((resolve, reject) => { this.onReady = resolve; this.onError = reject; });
    const attach = (player) => {
      this.#player = player;
      player.addListener('ready', () => { if (this.#player === player) this.onReady?.(); });
      player.addListener('playback_update', (e) => { if (this.#player === player) this.#onUpdate(e.data); });
    };
    if (!this.#player && background) {
      const player = this.#makeBackground(this.#box);
      attach(player);
      player.addListener('closed', (reason) => {
        if (this.#player !== player) return;
        this.onError?.(new SyncError('error', reason === 'busy' ? 'Un autre onglet utilise déjà le mode jeu.' : 'Le lecteur en arrière-plan ne répond pas. Reviens sur le jam.'));
      });
    }
    if (!opened) this.#player.loadUri(uri);
    else {
      const root = opened.slot.parentNode;
      await new Promise((resolve) => opened.api.createController(opened.slot, { uri, width: '100%', height: 152 }, (player) => {
        attach(player);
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
    this.#pauseAfterAd = false;
    const again = this.#held !== 'ad' && this.#track?.spotify.uri === track.spotify.uri && this.#last?.position > 0 && this.#sameTrack();
    await this.prepare(track);
    this.#respectAd();
    this.#waiting = false;
    if (this.#continuing) {
      this.#continuing = false;
      if (this.#last?.uri === track.spotify.uri && !this.#last.isPaused) {
        // Déjà en lecture. Le suivi mesurera le décalage sans relancer le morceau.
        this.#moved = this.#last.position > 0;
        this.#playAt = this.#now();
        return;
      }
    }
    // La lecture a pu changer entre la préparation et l'heure du départ.
    if (!this.#sameTrack()) {
      await this.#loadTrack(null);
      this.#respectAd();
    }
    this.#moved = false;
    this.#playAt = this.#now();
    this.#player.play();
    if (positionMs <= 300 && !again) return;
    for (let i = 0; i < 15 && !this.#moved; i++) await wait(200);
    if (this.#moved && !this.#held) await this.seek(positionMs + this.#now() - asked);
  }

  async pause() {
    if (this.#held === 'ad') { this.#pauseAfterAd = true; return; }
    if (this.#last && !this.#last.isPaused) this.#player?.pause();
  }
  #sameTrack() { return !this.#album || !this.#last?.uri || this.#last.uri === this.#track.spotify.uri; }
  async seek(positionMs) { if (!this.#held && this.#sameTrack()) this.#player.seek(positionMs / 1000); }

  async read() {
    const now = this.#now();
    const l = this.#last;
    const at = now + this.#offset();
    // Avant tout : un lecteur fermé pendant une pub resterait « en pub » pour toujours.
    // Après un extrait, en revanche, le rouvrir ne ferait que rejouer l'extrait.
    if (this.#player?.closed && this.#held !== 'preview') throw new SyncError('audio-closed', 'Le lecteur en arrière-plan s’est fermé.');
    if (this.#lost()) {
      this.destroy();
      throw new SyncError('stalled', 'Le lecteur Spotify s’est arrêté, on le relance.');
    }
    if (this.#held) return { held: this.#held, at };
    const age = l ? now - l.at : 0;
    const ended = Boolean(l?.duration) && l.position >= l.duration;
    const playing = Boolean(l) && !l.isPaused;
    // Le navigateur peut accepter play() mais garder la position à zéro tant
    // que l'onglet est masqué. Ne pas répéter play() ni réclamer un clic.
    if (!this.#moved && now - this.#playAt > 8000 && this.#hidden()) {
      this.#waiting = true;
      return { held: 'waiting', at };
    }
    if (this.#waiting) {
      this.#waiting = false;
      if (!this.#moved) this.#playAt = now;
    }
    // Sans clic dans la page, le navigateur refuse le son : le lecteur ne démarre jamais.
    // Après un clic, c'est plutôt l'ordinateur qui est lent : on patiente davantage.
    const refused = !this.#moved && now - this.#playAt > (globalThis.navigator?.userActivation?.hasBeenActive ? 20000 : 8000);
    return {
      active: true,
      playing: playing && !refused,
      buffering: !refused && (!this.#moved || (playing && (l.isBuffering || ended || age > 3500))),
      sameTrack: this.#sameTrack(),
      positionMs: l ? l.position + (playing && this.#moved ? age : 0) : 0,
      precisionMs: 100,
      at,
    };
  }

  destroy() {
    this.#player?.destroy();
    this.#player = this.#track = this.#ready = this.#album = this.#last = this.#held = null;
    this.#pauseAfterAd = false;
    this.#box.replaceChildren();
  }
}

export function createFreeDriver({ box, clockOffset, onStatus, useBackground }) {
  const backend = new FreeBackend(box, clockOffset, { useBackground });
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
