// Suit un jam sans page ouverte. Apple Music est piloté d'ici ; Spotify l'est par
// le serveur, une fois le compte relié. Ce qui touche au navigateur vient de background.js.
import { appleDriver } from './apple-driver.js';

// Accepte le code seul ou le lien d'invitation entier. `sites` : adresses permises.
export function parseInvite(text, sites) {
  const raw = String(text ?? '').trim();
  let site = sites.find((s) => s.startsWith('https:')) ?? sites[0];
  let code = raw;
  if (/[/:]/.test(raw)) {
    let url;
    try { url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
    if (!sites.includes(`${url.protocol}//${url.hostname}`)) return null;
    site = url.origin;
    code = /^\/j\/([^/]+)\/?$/.exec(url.pathname)?.[1] ?? '';
  }
  code = code.toUpperCase().replace(/[\s-]/g, '');
  return /^[A-Z0-9]{10}$/.test(code) ? { site, code } : null;
}

const EMPTY = { connected: false, status: 'idle', message: null, track: null, people: 0 };

export class Jam {
  #ws = null;
  #driver = null;
  #info = null; // { site, code, name, key, service }
  #myId = null;
  #askedLogin = false;
  #claiming = null; // reliaison du compte Spotify en attente de réponse
  #view = EMPTY;
  #error = null; // pourquoi le jam s'est arrêté
  #clock = { offset: 0, best: Infinity, timers: [] };
  #retry = 0;
  #retryTimer = null;
  #command; #save; #onChange; #onLogin; #Socket;

  constructor({ command, save, onChange = () => {}, onLogin = () => {}, Socket = WebSocket }) {
    this.#command = command;
    this.#save = save;
    this.#onChange = onChange;
    this.#onLogin = onLogin; // (site) : le compte Spotify reste à connecter
    this.#Socket = Socket;
  }

  get active() { return Boolean(this.#info); }
  get service() { return this.#info?.service ?? null; }
  get site() { return this.#info?.site ?? null; }
  get view() { return { active: this.active, service: this.service, error: this.#error, ...this.#view }; }

  async start(info) {
    await this.leave();
    this.#info = info;
    this.#error = null;
    this.#retry = 0;
    this.#askedLogin = false;
    this.#driver = info.service === 'spotify' ? null : this.#appleDriver();
    this.#update(EMPTY);
    this.#connect();
    await this.#save(info);
  }

  #appleDriver() {
    return appleDriver({
      command: this.#command,
      clockOffset: () => this.#clock.offset,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      onStatus: ({ status, message = null, driftMs = null }) => {
        if (!this.active) return;
        this.#update({ status, message });
        this.#send({ type: 'status', status, message, driftMs });
      },
    });
  }

  rejoin() {
    if (this.#driver) this.#driver.rejoin();
    else this.#send({ type: 'rejoin' });
  }

  // Relie le compte Spotify que la personne vient de connecter sur le site.
  // Refusé si l'extension ne l'attend pas. Renvoie une erreur à montrer, ou null.
  claim(token) {
    if (this.service !== 'spotify' || !this.#view.connected || !['login', 'auth'].includes(this.#view.status)) {
      return Promise.resolve('L’extension n’attend pas de connexion. Rejoins d’abord un jam avec son icône.');
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.#claiming?.('Le jam ne répond pas, recommence.'), 8000);
      this.#claiming = (error) => { clearTimeout(timer); this.#claiming = null; resolve(error); };
      this.#send({ type: 'claim', token });
    });
  }

  async leave() {
    if (!this.active) return;
    this.#send({ type: 'leave' });
    await this.#stop();
  }

  async #stop(error = null) {
    const ws = this.#ws;
    const driver = this.#driver;
    this.#ws = this.#driver = this.#info = null;
    this.#error = error;
    this.#claiming?.('Tu as quitté le jam.');
    clearTimeout(this.#retryTimer);
    this.#stopClock();
    ws?.close();
    this.#update(EMPTY);
    await this.#save(null);
    await driver?.stop();
  }

  #update(change) {
    this.#view = { ...this.#view, ...change };
    this.#onChange();
  }

  #send(msg) {
    if (this.#ws?.readyState === 1) this.#ws.send(JSON.stringify(msg));
  }

  #connect() {
    const { site, key } = this.#info;
    const ws = new this.#Socket(`${site.replace(/^http/, 'ws')}/ws-extension`, `jam.${key}`);
    this.#ws = ws;
    let welcomed = false;
    ws.onopen = () => {
      if (ws !== this.#ws) return;
      this.#send({ type: 'hello', code: this.#info.code, name: this.#info.name });
      this.#startClock();
    };
    ws.onmessage = ({ data }) => {
      if (ws !== this.#ws) return;
      const m = JSON.parse(data);
      if (m.type === 'welcome') {
        welcomed = true;
        this.#retry = 0;
        this.#myId = m.id;
        if (this.#driver) {
          this.#send({ type: 'service', service: 'apple' });
          this.#send({ type: 'apple-player' });
          this.#send({ type: 'status', status: this.#view.status, message: this.#view.message });
        } else if (m.service !== 'spotify') {
          this.#update({ status: 'login' });
          if (!this.#askedLogin) { this.#askedLogin = true; this.#onLogin(this.site); }
        }
        this.#update({ connected: true });
      } else if (m.type === 'error' && !welcomed) this.#stop(m.message); // jam complet
      else this.#onMessage(m);
    };
    ws.onclose = () => {
      if (ws !== this.#ws) return;
      this.#stopClock();
      this.#update({ connected: false });
      this.#retryTimer = setTimeout(() => this.#connect(), Math.min(1000 * 2 ** this.#retry++, 15000));
    };
  }

  #onMessage(m) {
    if (m.type === 'clock') this.#onClock(m);
    if (m.type === 'gone') this.#stop('Ce jam n’existe pas ou plus. Demande un nouveau code.');
    if (m.type === 'kicked') this.#stop('Le créateur du jam t’en a retiré.');
    if (m.type === 'claimed') this.#claiming?.(null);
    if (m.type === 'error') this.#claiming?.(m.message);
    if (m.type === 'lookup') {
      const reply = (songs) => this.#send({ type: 'lookup-result', id: m.id, songs });
      this.#command('catalog', m.query).then((r) => reply(r?.songs ?? null), () => reply(null));
    }
    if (m.type === 'state') this.#onState(m);
  }

  #onState({ code, target, members }) {
    // Le code change quand quelqu'un est exclu : on garde le nouveau.
    if (code !== this.#info.code) {
      this.#info = { ...this.#info, code };
      this.#save(this.#info);
    }
    const t = target.track;
    this.#update({ people: members.length, track: t && { title: t.title, artist: t.artist, artwork: t.artwork ?? null } });
    if (this.#driver) return this.#driver.setTarget(target);
    // Spotify : le serveur pilote et connaît l'état du lecteur.
    const me = members.find((m) => m.id === this.#myId);
    return this.#update(me?.service === 'spotify' ? { status: me.status, message: me.message } : { status: 'login', message: null });
  }

  // ---------- Horloge commune ----------

  #startClock() {
    this.#stopClock();
    this.#clock.best = Infinity;
    const ask = () => this.#send({ type: 'clock', t0: Date.now() });
    let n = 0;
    const burst = setInterval(() => { ask(); if (++n >= 6) clearInterval(burst); }, 250);
    // Cet échange régulier empêche aussi Chrome d'endormir l'extension (limite : 30 s).
    const steady = setInterval(() => { this.#clock.best *= 1.5; ask(); }, 20000);
    this.#clock.timers = [burst, steady];
  }

  #stopClock() {
    for (const t of this.#clock.timers) clearInterval(t);
  }

  #onClock({ t0, server }) {
    const rtt = Date.now() - t0;
    // La mesure la plus rapide est la plus juste.
    if (rtt > this.#clock.best) return;
    this.#clock.best = Math.max(rtt, 1);
    this.#clock.offset = server - (t0 + rtt / 2);
  }
}
