// Connexion Spotify (OAuth PKCE, sans secret) et pilotage de l'app Spotify
// de chaque ami via l'API officielle « Connect ». Les jetons restent en mémoire.
import { createHash, randomBytes } from 'node:crypto';
import { SyncError } from '../extension/sync-driver.js';
import { score } from './match.js';

const API = process.env.SPOTIFY_API_URL ?? 'https://api.spotify.com/v1';
const ACCOUNTS = process.env.SPOTIFY_ACCOUNTS_URL ?? 'https://accounts.spotify.com';
// Lecture seule pour la bibliothèque : l'app ne peut rien y changer.
const SCOPES = 'user-read-playback-state user-modify-playback-state user-read-recently-played user-library-read playlist-read-private playlist-read-collaborative';

// Un Client ID fait 32 caractères hexadécimaux ; tout autre texte (« a-remplir ») = pas configuré.
export const spotifyClientId = () => /^[0-9a-f]{32}$/i.exec(process.env.SPOTIFY_CLIENT_ID?.trim() ?? '')?.[0] ?? null;

export function startLogin(redirectUri) {
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(16).toString('base64url');
  const url = new URL(`${ACCOUNTS}/authorize`);
  url.search = new URLSearchParams({
    client_id: spotifyClientId(),
    response_type: 'code',
    redirect_uri: redirectUri,
    scope: SCOPES,
    state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  return { url: url.href, state, verifier };
}

async function tokenRequest(params) {
  const res = await fetch(`${ACCOUNTS}/api/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: spotifyClientId(), ...params }),
    signal: AbortSignal.timeout(10000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new SyncError('auth', `Connexion Spotify refusée (${body.error ?? res.status}).`);
  return body;
}

export async function finishLogin(code, verifier, redirectUri) {
  const tokens = await tokenRequest({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri });
  const account = new SpotifyAccount(tokens);
  const me = await account.request('GET', '/me');
  account.name = me?.display_name ?? null;
  return account;
}

// Spotify limite le nombre de demandes de toute l'app, tous comptes confondus, et par
// famille de demandes : une recherche bloquée ne doit pas empêcher de mettre en pause.
const blocked = new Map(); // famille -> heure de fin
const family = (method, path) => (!path.startsWith('/me/player') ? 'catalogue' : method === 'GET' ? 'état' : 'commandes');
const busy = (until) => Object.assign(new SyncError('busy', 'Spotify demande de ralentir, on réessaie.'), { retryMs: Math.max(1000, until - Date.now() + 200) });

export class SpotifyAccount {
  #access; #refresh; #expiresAt; #refreshing = null;

  constructor(tokens) { this.#store(tokens); }

  #store(t) {
    this.#access = t.access_token;
    this.#refresh = t.refresh_token ?? this.#refresh;
    this.#expiresAt = Date.now() + (t.expires_in ?? 3600) * 1000;
  }

  #renew() {
    this.#refreshing ??= tokenRequest({ grant_type: 'refresh_token', refresh_token: this.#refresh })
      .then((t) => this.#store(t))
      .finally(() => { this.#refreshing = null; });
    return this.#refreshing;
  }

  async request(method, path, body, retried = false) {
    const kind = family(method, path);
    if (Date.now() < (blocked.get(kind) ?? 0)) throw busy(blocked.get(kind));
    if (Date.now() > this.#expiresAt - 60000) await this.#renew();
    const res = await fetch(API + path, {
      method,
      headers: { authorization: `Bearer ${this.#access}`, ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 204) return null;
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* certaines réponses ne sont pas du JSON */ }
    if (res.ok) return data;

    const reason = data?.error?.reason;
    const message = data?.error?.message ?? text.slice(0, 200);
    if (res.status === 401 && !retried) {
      await this.#renew();
      return this.request(method, path, body, true);
    }
    if (res.status === 401) throw new SyncError('auth', 'Reconnecte ton compte Spotify.');
    if (res.status === 429) {
      const seconds = Number(res.headers.get('retry-after')) || 5;
      blocked.set(kind, Date.now() + seconds * 1000);
      console.warn(`Spotify limite les demandes (${kind}) pendant ${seconds} s${reason ? ` : ${reason}` : ''}`);
      throw busy(blocked.get(kind));
    }
    if (res.status === 403 && /scope/i.test(message)) throw new SyncError('auth', 'Reconnecte Spotify pour voir tes titres.');
    if (reason === 'PREMIUM_REQUIRED') throw new SyncError('premium', 'Il faut Spotify Premium pour être synchronisé.');
    if (res.status === 403 && /not (be )?registered|developer dashboard/i.test(message)) {
      throw new SyncError('not-allowed', 'Ce compte n’est pas dans la liste « User Management » de l’app Spotify.');
    }
    const err = new SyncError('error', `Spotify : ${message || res.status}`);
    err.http = res.status;
    err.reason = reason;
    throw err;
  }
}

export class SpotifyBackend {
  constructor(account) {
    this.account = account;
    this.deviceId = null; // appareil choisi, sinon l'appareil actif
    this.pinned = false;
    this.devices = [];
    this.track = null;
    this.launch = null; // dernier départ demandé : { at, positionMs }
    this.odd = null; // titre inattendu entendu après un départ
    this.aliases = new Set(); // autres éditions du titre en cours, acceptées
  }

  async refreshDevices() {
    const data = await this.account.request('GET', '/me/player/devices');
    this.devices = (data?.devices ?? [])
      .filter((d) => d.id && !d.is_restricted)
      .map((d) => ({ id: d.id, name: d.name, type: d.type, active: d.is_active }));
    return this.devices;
  }

  choose(deviceId) {
    this.deviceId = deviceId;
    this.pinned = true;
  }

  async #ensureDevice() {
    // Appareil choisi dans les options : on n'en change pas. Sinon on suit l'appareil
    // actif : la personne a pu passer du téléphone à l'ordinateur entre deux titres.
    if (this.pinned) return;
    let devices;
    try {
      devices = await this.refreshDevices();
    } catch (e) {
      if (this.deviceId) return; // liste indisponible : on garde l'appareil connu
      throw e;
    }
    if (this.pinned) return; // choisi pendant la recherche
    const active = devices.find((d) => d.active);
    if (!active && this.deviceId) return;
    const pick = active ?? devices[0];
    if (!pick) throw new SyncError('no-device', 'Ouvre l’app Spotify et lance un titre une seconde : on prend le relais.');
    this.deviceId = pick.id;
  }

  // La latence de recherche d'appareil est absorbée ici, avant l'heure du départ.
  async prepare(track) {
    this.track = track;
    await this.#ensureDevice();
  }

  async start(track, positionMs) {
    if (this.launch?.uri !== track.spotify.uri) { this.odd = null; this.aliases.clear(); }
    this.track = track;
    this.launch = { uri: track.spotify.uri, at: Date.now(), positionMs };
    try {
      await this.account.request('PUT', `/me/player/play?device_id=${encodeURIComponent(this.deviceId)}`, {
        uris: [track.spotify.uri],
        position_ms: positionMs,
      });
    } catch (e) {
      if (e.http === 404) {
        this.deviceId = null;
        this.pinned = false;
        throw new SyncError('no-device', 'Ouvre l’app Spotify et lance un titre une seconde : on prend le relais.');
      }
      throw e;
    }
  }

  async pause() {
    await this.account.request('PUT', '/me/player/pause').catch((e) => {
      if (e.http !== 403 && e.http !== 404) throw e; // déjà en pause / plus d'appareil
    });
  }

  async seek(positionMs) {
    await this.account.request('PUT', `/me/player/seek?position_ms=${positionMs}`);
  }

  async read() {
    const t0 = Date.now();
    const s = await this.account.request('GET', '/me/player');
    const at = (t0 + Date.now()) / 2;
    if (!s?.item) return { active: Boolean(s), playing: false, sameTrack: false, positionMs: 0, at };
    // En répétition, l'app rejouerait le début de chaque titre en attendant le suivant.
    if (s.repeat_state && s.repeat_state !== 'off' && this.launch && !this.launch.repeatOff) {
      this.launch.repeatOff = true;
      this.account.request('PUT', '/me/player/repeat?state=off').catch(() => {});
    }
    return {
      active: true,
      playing: s.is_playing,
      sameTrack: this.#isOurs(s.item, s.is_playing, s.progress_ms ?? 0),
      positionMs: s.progress_ms ?? 0,
      at,
    };
  }

  // Spotify remplace parfois un titre par une autre édition du même enregistrement,
  // et ne le signale plus (`linked_from`) aux apps en mode développement.
  #isOurs(item, playing, progress) {
    const { uri, title = this.track.title ?? '', artist = this.track.artist, durationMs = this.track.durationMs } = this.track.spotify;
    if (item.uri === uri || item.linked_from?.uri === uri || this.aliases.has(item.uri)) return true;
    const heard = { title: item.name ?? '', artist: (item.artists ?? []).map((a) => a.name).join(', '), durationMs: item.duration_ms, isrc: item.external_ids?.isrc?.toUpperCase() };
    let ours = score({ title, artist, durationMs, isrc: this.track.isrc }, heard) >= 0.7;
    // Deux départs demandés, et deux fois le même autre titre qui démarre : c'est le nôtre.
    if (!ours && playing && this.launch) {
      const since = Date.now() - this.launch.at;
      const fresh = [since, since + this.launch.positionMs].some((x) => Math.abs(progress - x) < 4000);
      if (fresh && this.odd?.uri === item.uri && this.odd.at !== this.launch.at) ours = true;
      else if (fresh) this.odd = { uri: item.uri, at: this.launch.at };
    }
    if (ours) this.aliases.add(item.uri);
    return ours;
  }
}
