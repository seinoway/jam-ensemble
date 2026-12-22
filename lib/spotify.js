// Connexion Spotify (OAuth PKCE, sans secret) et pilotage de l'app Spotify
// de chaque ami via l'API officielle « Connect ». Les jetons restent en mémoire.
import { createHash, randomBytes } from 'node:crypto';
import { SyncError } from '../extension/sync-driver.js';
import { coreTitle } from './match.js';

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

export class SpotifyAccount {
  #access; #refresh; #expiresAt; #refreshing = null; #blockedUntil = 0;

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
    if (Date.now() < this.#blockedUntil) throw new SyncError('busy', 'Spotify demande de ralentir, on réessaie.');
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
      this.#blockedUntil = Date.now() + (Number(res.headers.get('retry-after')) || 5) * 1000;
      throw new SyncError('busy', 'Spotify demande de ralentir, on réessaie.');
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

// Spotify remplace parfois un titre par son équivalent local (« relinking »), et ne dit
// plus toujours lequel il remplace. Le nom seul ne suffit pas : des titres sont homonymes.
const sameSong = (item, asked) => Boolean(asked.artist) && item.artists?.[0]?.name === asked.artist
  && Math.abs(item.duration_ms - asked.durationMs) < 2000 && coreTitle(item.name) === coreTitle(asked.title);

export class SpotifyBackend {
  constructor(account) {
    this.account = account;
    this.deviceId = null; // appareil choisi, sinon l'appareil actif
    this.pinned = false;
    this.devices = [];
    this.track = null;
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
    this.track = track;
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
    const uri = this.track.spotify.uri;
    return {
      active: true,
      playing: s.is_playing,
      sameTrack: s.item.uri === uri || s.item.linked_from?.uri === uri || sameSong(s.item, this.track.spotify),
      positionMs: s.progress_ms ?? 0,
      at,
    };
  }
}
