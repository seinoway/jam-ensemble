// L'extension rejoint un vrai serveur avec un code, avec un faux lecteur Apple Music.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Jam, parseInvite } from '../extension/jam.js';

const PORT = 4920;
const BASE = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let server;
before(async () => {
  server = spawn(process.execPath, ['server.js'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env: { ...process.env, PORT, BASE_URL: '', ITUNES_URL: 'http://127.0.0.1:9' } });
  for (let i = 0; i < 50; i++) { if (await fetch(`${BASE}/healthz`).then((r) => r.ok, () => false)) return; await wait(100); }
});
after(() => server.kill());

class ExtensionSocket extends WebSocket {
  constructor(url, protocol) { super(url, protocol, { origin: `chrome-extension://${'a'.repeat(32)}` }); }
}

// Se comporte comme l'onglet Apple Music.
function fakeApple() {
  const s = { id: null, playing: false, pos: 0, at: 0 };
  const pos = () => (s.playing ? s.pos + Date.now() - s.at : s.pos);
  const command = async (cmd, a = {}) => {
    await wait(30);
    if (cmd === 'prepare' && s.id !== a.id) Object.assign(s, { id: a.id, playing: false, pos: 0 });
    if (cmd === 'start') Object.assign(s, { id: a.id, playing: true, pos: a.positionMs, at: Date.now() });
    if (cmd === 'pause') Object.assign(s, { pos: pos(), playing: false });
    if (cmd === 'seek') Object.assign(s, { pos: a.positionMs, at: Date.now() });
    if (cmd === 'catalog') return { songs: [] };
    return { active: true, playing: s.playing, buffering: false, sameTrack: s.id === a.id, positionMs: pos(), precisionMs: 0, at: Date.now() };
  };
  return { s, pos, command };
}

async function host() {
  const cookie = (await fetch(`${BASE}/api/config`)).headers.get('set-cookie').split(';')[0];
  const { code } = await (await fetch(`${BASE}/api/rooms`, { method: 'POST', headers: { cookie } })).json();
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws`, { headers: { cookie, origin: BASE } });
  ws.msgs = []; ws.on('message', (d) => ws.msgs.push(JSON.parse(d)));
  await new Promise((r) => ws.on('open', r));
  ws.say = (m) => ws.send(JSON.stringify(m));
  ws.state = () => ws.msgs.filter((m) => m.type === 'state').at(-1);
  ws.say({ type: 'hello', code, name: 'Hôte' }); ws.say({ type: 'service', service: 'apple' }); ws.say({ type: 'apple-player' });
  await wait(100);
  return { ws, code };
}
function guest(code, key = 'k') {
  const apple = fakeApple(); const saved = [];
  const jam = new Jam({ command: apple.command, save: async (i) => { saved.push(i); }, Socket: ExtensionSocket });
  return { apple, saved, jam, join: () => jam.start({ site: BASE, code, name: 'Lina', key: key.repeat(32) }) };
}
const song = { type: 'add', song: { id: '77', attributes: { name: 'Mon titre', artistName: 'x', durationInMillis: 60000 } } };

test('code ou lien : seuls ceux de notre site sont acceptés', () => {
  const sites = ['http://127.0.0.1', 'https://jam.example'];
  const ok = { site: 'https://jam.example', code: 'ABCDEFGH23' };
  for (const t of ['ABCDEFGH23', ' abcde-fgh23 ', 'https://jam.example/j/ABCDEFGH23', 'jam.example/j/abcdefgh23/']) assert.deepEqual(parseInvite(t, sites), ok, t);
  assert.equal(parseInvite('http://127.0.0.1:3000/j/ABCDEFGH23', sites).site, 'http://127.0.0.1:3000');
  for (const t of ['', null, 'ABC', 'https://pirate.example/j/ABCDEFGH23', 'http://jam.example/j/ABCDEFGH23', 'https://jam.example/', 'javascript:alert(1)']) assert.equal(parseInvite(t, sites), null, String(t));
});

test('rejoint avec le code, suit la musique, puis quitte', async () => {
  const { ws, code } = await host();
  const { apple, saved, jam, join } = guest(code);
  await join(); await wait(300);
  assert.equal(jam.view.connected, true); assert.equal(jam.view.people, 2);
  ws.say(song); await wait(4500);
  const { startedAt } = ws.state().target;
  assert.equal(apple.s.id, '77'); assert.equal(jam.view.track.title, 'Mon titre'); assert.equal(jam.view.status, 'ok');
  assert.ok(Math.abs(apple.pos() - (Date.now() - startedAt)) < 300, `écart ${apple.pos() - (Date.now() - startedAt)}`);
  assert.equal(ws.state().members.find((m) => m.name === 'Lina').status, 'ok');
  ws.say({ type: 'pause' }); await wait(300); assert.equal(apple.s.playing, false);
  ws.say({ type: 'resume' }); await wait(1500); assert.equal(apple.s.playing, true);
  await jam.leave(); await wait(100);
  assert.equal(apple.s.playing, false); assert.equal(jam.view.active, false); assert.equal(saved.at(-1), null);
  assert.equal(ws.state().members.length, 1);
  ws.close();
});

test('code inconnu ou exclusion : le jam s’arrête et dit pourquoi', async () => {
  const lost = guest('ZZZZZZZZZZ', 'z'); await lost.join(); await wait(300);
  assert.equal(lost.jam.view.active, false); assert.match(lost.jam.view.error, /n’existe pas/);
  const { ws, code } = await host();
  const g = guest(code, 'g'); await g.join(); await wait(300);
  ws.say({ type: 'kick', id: ws.state().members.find((m) => m.name === 'Lina').id }); await wait(300);
  assert.equal(g.jam.view.active, false); assert.match(g.jam.view.error, /retiré/);
  ws.close();
});
