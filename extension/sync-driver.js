// Moteur de synchronisation, commun à Spotify (exécuté sur le serveur) et à
// Apple Music (exécuté dans le navigateur). Il lance le titre au bon moment,
// mesure le décalage réel, puis recale en apprenant la latence du lecteur.
//
// Un `backend` fournit :
//   prepare?(track)            charge le titre sans le lancer
//   start(track, positionMs)   lance la lecture à cette position
//   pause(), seek(positionMs)
//   read() -> { active, playing, buffering, sameTrack, positionMs, at, precisionMs }
//             où `at` est l'heure (horloge commune) de la mesure, ou bien
//             { held: 'ad' } quand le service passe autre chose et qu'il faut patienter

export class SyncError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.code = code;
  }
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const END_ZONE_MS = 3000;

// Panne ou limite passagère : on ne sait pas ce que fait le lecteur. Ce n'est
// surtout pas une raison de relancer le titre, qui joue sans doute très bien.
const passing = (e) => typeof e.code !== 'string' || e.code === 'busy' || e.code === 'error';

// Résumé de ce qu'un lecteur doit faire. En texte, car `track.<service>` peut
// être complété après coup sur le même objet.
const describe = (t, service) =>
  t && JSON.stringify([t.track?.id, t.track?.[service] ?? null, t.playing, t.startedAt, t.playing ? 0 : t.position]);

export class SyncDriver {
  #backend; #now; #setTimer; #onStatus; #opts;
  #gen = 0;
  #target = null;
  #key = null;
  #chain = Promise.resolve();
  #wakers = new Set();
  #sounding = false; // vrai si c'est nous qui avons lancé du son
  #corrections = 0;

  constructor({ service, backend, now = Date.now, setTimer = setTimeout, onStatus = () => {}, ...opts }) {
    this.service = service;
    this.#backend = backend;
    this.#now = now;
    this.#setTimer = setTimer;
    this.#onStatus = onStatus;
    this.#opts = { toleranceMs: 600, settleMs: 2000, pollMs: 6000, retryMs: 4000, latencyMs: 500, sleptMs: 5000, ...opts };
    this.startLatency = this.#opts.latencyMs;
    this.seekLatency = this.#opts.latencyMs;
    this.offsetMs = 0;
    this.detached = false;
  }

  setTarget(target, force = false) {
    // Même titre, même départ : ne pas relancer un lecteur qui joue déjà.
    const key = describe(target, this.service);
    const same = !force && key === this.#key;
    this.#target = target;
    this.#key = key;
    if (same) return;
    const gen = ++this.#gen;
    this.#wake();
    this.#run(gen, target).catch((e) => this.#onStatus({ status: 'error', message: e.message }));
  }

  setOffset(ms) {
    this.offsetMs = ms;
    this.#corrections = 0;
    this.#wake();
  }

  // Après un « je me suis mis en pause de mon côté », ou pour retenter tout de suite.
  rejoin() {
    this.detached = false;
    if (this.#target) this.setTarget(this.#target, true);
  }

  // Quitte le jam en coupant le son qu'on avait lancé.
  async stop() {
    this.#gen++;
    this.#target = this.#key = null;
    this.#wake();
    if (this.#sounding && !this.detached) {
      this.#sounding = false;
      await this.#send(() => true, () => this.#backend.pause()).catch(() => {});
    }
  }

  #wake() {
    for (const w of this.#wakers) w();
  }

  #sleep(ms) {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { this.#wakers.delete(done); resolve(); };
      this.#wakers.add(done);
      this.#setTimer(done, ms);
    });
  }

  // Une commande à la fois, et jamais une commande devenue périmée.
  #send(live, fn) {
    const p = this.#chain.then(() => (live() ? fn() : undefined));
    this.#chain = p.catch(() => {});
    return p;
  }

  async #run(gen, t) {
    const live = () => gen === this.#gen;
    if (this.detached) return;

    const playable = t.track?.[this.service];
    if (!t.track || !t.playing || !playable) {
      this.#onStatus({ status: !t.track ? 'idle' : !playable ? 'unavailable' : 'paused' });
      if (this.#sounding) {
        this.#sounding = false;
        for (let i = 0; i < 5 && (i === 0 || live()); i++) {
          try { await this.#send(() => i === 0 || live(), () => this.#backend.pause()); break; } catch (e) { await this.#sleep(e.retryMs ?? this.#opts.retryMs); }
        }
      }
      return;
    }

    this.#onStatus({ status: 'starting' });
    let failures = 0;
    let doubt = false; // départ demandé, mais réponse en erreur : a-t-il eu lieu ?
    while (live()) {
      try {
        // Avant de relancer : la première demande a pu aboutir malgré l'erreur.
        if (doubt) {
          const r = await this.#backend.read().catch(() => null);
          if (!live()) return;
          if (r?.playing && r.sameTrack) { await this.#follow(live, t); return; }
        }
        doubt = false;
        if (this.#backend.prepare) await this.#send(live, () => this.#backend.prepare(t.track));
        while (live()) {
          const wait = t.startedAt - this.startLatency - this.offsetMs - this.#now();
          if (wait <= 0) break;
          await this.#sleep(wait);
        }
        if (!live()) return;
        await this.#send(live, () => {
          this.#sounding = doubt = true;
          return this.#backend.start(t.track, this.#aim(t, this.startLatency));
        });
        await this.#follow(live, t);
        return;
      } catch (e) {
        if (!live()) return;
        this.#onStatus({ status: typeof e.code === 'string' ? e.code : 'error', message: e.message });
        // De plus en plus espacé : relancer sans fin ferait entendre le titre en boucle.
        doubt &&= passing(e);
        const again = passing(e) && e.code !== 'busy' ? 2 ** Math.min(failures, 4) : 1;
        failures++;
        await this.#sleep(Math.max(e.retryMs ?? 0, this.#opts.retryMs * again));
      }
    }
  }

  // Position à demander maintenant pour être pile à l'heure une fois la latence écoulée.
  #aim(t, latency) {
    return Math.max(0, Math.round(this.#now() + latency + this.offsetMs - t.startedAt));
  }

  async #follow(live, t) {
    const o = this.#opts;
    let confirmed = false;
    let misses = 0;
    let held = null;
    let unread = 0; // lectures d'état ratées de suite
    let steady = 0; // mesures correctes de suite
    let before = null; // décalage qui a motivé le dernier saut
    let useless = 0; // sauts restés sans effet
    let wokeAt = -Infinity; // réveil d'une mise en veille
    let lastCommand = 'start';
    let wait = o.settleMs;
    this.#corrections = 0;

    while (live()) {
      const asleepAt = this.#now();
      await this.#sleep(wait);
      if (!live()) return;
      if (this.#now() - asleepAt - wait > o.sleptMs) { wokeAt = this.#now(); useless = this.#corrections = 0; before = null; }
      let r;
      try { r = await this.#backend.read(); } catch (e) {
        if (!passing(e)) throw e;
        if (!live()) return;
        if (++unread >= 2) this.#onStatus(e.code === 'busy' ? { status: 'unchecked', message: 'Lecture en cours.' } : { status: 'error', message: e.message });
        wait = Math.min(30000, Math.max(e.retryMs ?? 0, o.retryMs));
        continue;
      }
      if (!live()) return;
      unread = 0;

      // Pub en cours : on n'y touche pas, et on se recale dès qu'elle est finie.
      if (r.held) {
        if (r.held !== held) this.#onStatus({ status: r.held });
        held = r.held;
        wait = 700;
        continue;
      }
      if (held && !r.buffering) {
        held = lastCommand = before = null;
        this.#corrections = useless = 0;
        if (!r.playing) {
          confirmed = false;
          await this.#send(live, () => this.#backend.start(t.track, this.#aim(t, this.startLatency)));
          wait = o.settleMs;
          continue;
        }
      }

      const expected = r.at - t.startedAt + this.offsetMs;
      // Sur les dernières secondes le lecteur peut déjà s'être arrêté : normal.
      if (expected > t.track.durationMs - END_ZONE_MS) { wait = o.pollMs; continue; }

      if (r.buffering) { this.#onStatus({ status: 'starting' }); wait = 1000; continue; }

      if (!r.active || !r.playing || !r.sameTrack) {
        // L'ordinateur ou l'onglet s'était endormi : c'est lui qui a coupé le son, pas la personne.
        if (this.#now() - wokeAt < 15000) {
          wokeAt = -Infinity;
          confirmed = false;
          misses = 0;
          this.#onStatus({ status: 'starting' });
          await this.#send(live, () => this.#backend.start(t.track, this.#aim(t, this.startLatency)));
          lastCommand = null; // un réveil est lent : il n'apprend rien sur la latence
          wait = o.settleMs;
          continue;
        }
        misses++;
        if (!confirmed) {
          if (misses >= 4) throw o.refused ?? new SyncError('error', 'La lecture n’a pas démarré.');
          wait = 1000;
          continue;
        }
        if (misses < 2) { wait = 800; continue; }
        if (!r.active) throw new SyncError('no-device', 'Le lecteur a disparu.');
        // La personne a mis pause ou lancé autre chose : on ne se bat pas avec elle.
        this.detached = true;
        this.#sounding = false;
        this.#onStatus({ status: 'detached' });
        return;
      }

      // Une fois le son revenu, respecter toute nouvelle pause personnelle.
      wokeAt = -Infinity;
      confirmed = true;
      misses = 0;
      const drift = Math.round(r.positionMs - expected);
      this.#onStatus({ status: 'ok', driftMs: drift });

      if (lastCommand && Math.abs(drift) < 5000) {
        const key = lastCommand === 'start' ? 'startLatency' : 'seekLatency';
        this[key] = clamp(this[key] - drift * 0.7, 0, 3000);
      }
      lastCommand = null;

      const tolerance = o.toleranceMs + (r.precisionMs ?? 0);
      const gap = Math.abs(drift);
      // Un saut qui n'arrange rien (certains lecteurs repartent alors de zéro) n'est pas répété sans fin.
      if (before !== null) useless = gap > 2000 && gap > before / 2 ? useless + 1 : 0;
      before = null;
      if (gap > tolerance && useless < 2 && (this.#corrections < 3 || gap > 2000)) {
        this.#corrections++;
        steady = 0;
        try { await this.#send(live, () => this.#backend.seek(this.#aim(t, this.seekLatency))); } catch (e) {
          if (!passing(e)) throw e;
          wait = Math.min(30000, Math.max(e.retryMs ?? 0, o.retryMs));
          continue;
        }
        before = gap;
        lastCommand = 'seek';
        wait = Math.min(o.settleMs * this.#corrections, 10000);
      } else {
        // Tout va bien : on interroge moins souvent, Spotify limite le nombre de demandes.
        wait = ++steady > 3 ? o.calmMs ?? o.pollMs : o.pollMs;
      }
    }
  }
}
