// Minuterie dans un Web Worker : les navigateurs ralentissent celles des
// onglets en arrière-plan (jusqu'à une fois par minute), pas celles-ci.
const source = 'onmessage = ({ data: [id, ms] }) => setTimeout(() => postMessage(id), ms)';
const pending = new Map();
let worker = null;
let next = 1;
try {
  worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
  worker.onmessage = ({ data }) => { pending.get(data)?.(); pending.delete(data); };
} catch { /* repli sur setTimeout */ }

export function steadyTimeout(fn, ms) {
  if (!worker) return setTimeout(fn, ms);
  const id = next++;
  pending.set(id, fn);
  worker.postMessage([id, ms]);
}
