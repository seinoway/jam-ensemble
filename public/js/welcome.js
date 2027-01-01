// Accueil : égaliseur animé, et côté mis en avant sous la souris ou au clavier.
// Aucune musique ne joue ici : le rythme est simulé.
const BARS = 44;
const ROWS = 18;
const SHAPE = Array.from({ length: BARS }, (_, i) => 0.5 + 0.22 * Math.sin(i * 2.4) + 0.18 * Math.sin(i * 0.9 + 1) + 0.1 * Math.sin(i * 5.1));
const STILL_AT = 900; // image fixe, pour qui a demandé moins d'animations
const sideOf = (i) => (i < BARS / 2 ? 'apple' : 'spotify');

export function createWelcome(home) {
  const canvas = home.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const stacked = matchMedia('(max-width: 760px)'); // comme dans style.css : un service en haut, l'autre en bas
  const levels = new Float32Array(BARS);
  const boost = { apple: 1, spotify: 1 };
  let side = null;
  let frame = null;

  function draw(t) {
    const scale = Math.min(devicePixelRatio || 1, 2);
    const W = Math.round(canvas.clientWidth * scale);
    const H = Math.round(canvas.clientHeight * scale);
    if (!W || !H) return;
    if (canvas.width !== W || canvas.height !== H) Object.assign(canvas, { width: W, height: H });
    ctx.clearRect(0, 0, W, H);
    const step = W / BARS;
    const wide = step * 0.72;
    const floor = H * 0.74;
    const cell = floor / (ROWS + 2);
    const s = t / 1000;
    const beat = Math.exp(-((s * 1.9) % 1) * 3.2);
    for (const k of Object.keys(boost)) {
      const wanted = !side ? 1 : side === k ? 1.28 : 0.5;
      boost[k] = calm.matches ? wanted : boost[k] + (wanted - boost[k]) * 0.1;
    }
    for (let i = 0; i < BARS; i++) {
      const power = boost[sideOf(i)];
      const wave = 0.5 + 0.3 * Math.sin(s * (2.1 + (i % 5) * 0.55) + i * 1.7) + 0.2 * Math.sin(s * (4.3 + (i % 3)) + i * 0.6);
      const target = Math.min(1, SHAPE[i] * (0.3 + 0.55 * wave + 0.45 * beat * (i % 3 ? 0.6 : 1)) * power);
      // Monte vite, retombe doucement.
      levels[i] = calm.matches ? target : Math.max(target, levels[i] - 0.014);
      const lit = Math.max(1, Math.round(levels[i] * ROWS));
      const light = 0.3 + 0.7 * Math.min(1, power) ** 2;
      const x = i * step + (step - wide) / 2;
      const paint = (alpha) => { ctx.fillStyle = `hsl(${Math.round(i * 312 / BARS)} 100% 53% / ${light * alpha})`; };
      for (let r = 0; r < lit + 3; r++) {
        paint(r < lit ? 1 : 0.28 - (r - lit) * 0.08); // les trois derniers blocs : une traînée
        ctx.fillRect(x, floor - (r + 1) * cell, wide, cell * 0.66);
      }
      // Reflet au sol : il s'écarte du centre et s'efface.
      const lean = ((i - (BARS - 1) / 2) / BARS) * 0.9;
      for (let r = 0; r < lit * 0.55; r++) {
        const y = floor + cell * 0.5 + r * cell * 0.8;
        if (y > H) break;
        paint(0.42 * (1 - r / (ROWS * 0.55)));
        ctx.fillRect(x + lean * (y - floor), y, wide, cell * 0.5);
      }
    }
    if (!('filter' in ctx)) return; // vieux Safari : sans la lueur
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.75;
    ctx.filter = `blur(${5 * scale}px)`;
    ctx.drawImage(canvas, 0, 0);
    ctx.restore();
  }

  function play() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame((t) => {
      if (home.hidden) return; // dans un jam, plus rien ne tourne
      draw(calm.matches ? STILL_AT : t);
      if (!calm.matches) play();
    });
  }

  function highlight(next) {
    if (next === side) return;
    side = next;
    if (side) home.dataset.side = side; else delete home.dataset.side;
    if (calm.matches) play();
  }
  home.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    const r = home.getBoundingClientRect();
    const first = stacked.matches ? e.clientY < r.top + r.height / 2 : e.clientX < r.left + r.width / 2;
    highlight(first ? 'apple' : 'spotify');
  });
  home.addEventListener('pointerleave', () => highlight(null));
  home.addEventListener('focusin', (e) => highlight(e.target.closest('[data-service-side]')?.dataset.serviceSide ?? null));
  home.addEventListener('focusout', () => highlight(null));
  calm.addEventListener('change', play);
  addEventListener('resize', () => { if (calm.matches) play(); });
  return { play };
}
