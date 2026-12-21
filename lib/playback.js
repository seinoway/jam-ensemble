// État de lecture d'un jam : qui passe, depuis quand, et la suite.
// Le serveur est la seule horloge ; tous les lecteurs visent `startedAt`.

export const LEAD_MS = 2000; // délai avant un nouveau titre, le temps que chacun charge
export const RESUME_LEAD_MS = 900; // délai avant une reprise ou un saut dans le titre
export const MAX_LIST = 200; // une playlist remplit la file jusqu'ici…
export const MAX_QUEUE = 230; // …et il reste toujours de la place pour un titre choisi à la main

export class Playback {
  constructor(now = Date.now) {
    this.now = now;
    this.queue = [];
    this.current = null;
    this.playing = false;
    this.startedAt = 0;
    this.position = 0;
    this.rev = 0;
    this.nextId = 1;
  }

  positionAt(at = this.now()) {
    if (!this.current) return 0;
    const raw = this.playing ? at - this.startedAt : this.position;
    return Math.min(Math.max(0, raw), this.current.durationMs);
  }

  target() {
    return {
      rev: this.rev,
      track: this.current,
      playing: this.playing,
      startedAt: this.startedAt,
      position: this.position,
    };
  }

  add(track, addedBy) {
    if (this.queue.length >= MAX_QUEUE) return null;
    const item = { ...track, id: String(this.nextId++), addedBy };
    // Un titre choisi à la main passe avant la suite d'une playlist.
    const i = this.queue.findIndex((t) => t.fromList);
    this.queue.splice(i < 0 ? this.queue.length : i, 0, item);
    if (!this.current) this.#next();
    return item;
  }

  // Ajoute à la suite, dans l'ordre, ce qui tient dans la file.
  addList(tracks, addedBy) {
    const items = tracks.slice(0, Math.max(0, MAX_LIST - this.queue.length))
      .map((t) => ({ ...t, id: String(this.nextId++), addedBy, fromList: true }));
    this.queue.push(...items);
    if (!this.current && items.length) this.#next();
    return items;
  }

  clear() {
    if (!this.queue.length) return false;
    this.queue = [];
    return true;
  }

  remove(id) {
    const i = this.queue.findIndex((t) => t.id === id);
    if (i < 0) return false;
    this.queue.splice(i, 1);
    return true;
  }

  // Place le titre juste avant `before`, ou à la fin si `before` est null. On
  // vise un titre et non un numéro : la file a pu avancer entre-temps.
  move(id, before = null) {
    const item = this.queue.find((t) => t.id === id);
    const rest = this.queue.filter((t) => t !== item);
    const to = before === null ? rest.length : rest.findIndex((t) => t.id === before);
    if (!item || to < 0 || this.queue[to] === item) return false;
    item.fromList = false; // placé à la main
    rest.splice(to, 0, item);
    this.queue = rest;
    return true;
  }

  playNow(id) {
    const i = this.queue.findIndex((t) => t.id === id);
    if (i < 0) return false;
    this.queue.unshift(...this.queue.splice(i, 1));
    this.#next();
    return true;
  }

  // `id` = titre que la personne voyait en cliquant : si deux amis passent le
  // même titre en même temps, on n'en saute qu'un seul.
  skip(id) {
    if (!this.current || this.current.id !== id) return false;
    this.#next();
    return true;
  }

  pause() {
    if (!this.current || !this.playing) return false;
    this.position = this.positionAt();
    this.playing = false;
    this.rev++;
    return true;
  }

  resume() {
    if (!this.current || this.playing) return false;
    this.playing = true;
    this.startedAt = this.now() + RESUME_LEAD_MS - this.position;
    this.rev++;
    return true;
  }

  seek(id, ms) {
    if (!this.current || this.current.id !== id || !Number.isFinite(ms)) return false;
    const pos = Math.min(Math.max(0, ms), Math.max(0, this.current.durationMs - 1000));
    this.position = pos;
    if (this.playing) this.startedAt = this.now() + RESUME_LEAD_MS - pos;
    this.rev++;
    return true;
  }

  // À appeler régulièrement : enchaîne quand le titre est fini.
  tick() {
    if (!this.current || !this.playing) return false;
    if (this.now() - this.startedAt < this.current.durationMs) return false;
    this.#next();
    return true;
  }

  #next() {
    this.current = this.queue.shift() ?? null;
    this.playing = Boolean(this.current);
    this.position = 0;
    this.startedAt = this.current ? this.now() + LEAD_MS : 0;
    this.rev++;
  }
}
