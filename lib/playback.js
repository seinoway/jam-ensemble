// État de lecture d'un jam : qui passe, depuis quand, et la suite.
// Le serveur est la seule horloge ; tous les lecteurs visent `startedAt`.

export const LEAD_MS = 2000; // délai avant un nouveau titre, le temps que chacun charge
export const RESUME_LEAD_MS = 900; // délai avant une reprise ou un saut dans le titre
export const MAX_QUEUE = 200;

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
    this.queue.push(item);
    if (!this.current) this.#next();
    return item;
  }

  remove(id) {
    const i = this.queue.findIndex((t) => t.id === id);
    if (i < 0) return false;
    this.queue.splice(i, 1);
    return true;
  }

  moveUp(id) {
    const i = this.queue.findIndex((t) => t.id === id);
    if (i < 1) return false;
    [this.queue[i - 1], this.queue[i]] = [this.queue[i], this.queue[i - 1]];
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
