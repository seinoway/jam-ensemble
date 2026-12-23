// JEU=1 node test/e2e-gratuit.mjs. Profil vierge, vrai Embed, extraits publics.
// Puppeteer permet ici de changer d'onglet sans émuler le focus sur la page du jam.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const puppeteer = createRequire(import.meta.url)('puppeteer-core');

export async function gameTest({ chromium, code, host, add, songs, until }) {
  const browser = await puppeteer.launch({
    executablePath: chromium.executablePath(),
    enableExtensions: true,
    // Sortie simulée. La sourdine par défaut fait fermer le document après 30 s.
    args: ['--disable-audio-output'],
    ignoreDefaultArgs: ['--mute-audio', '--disable-backgrounding-occluded-windows', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });
  try {
    const p = await browser.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(`http://127.0.0.1:4810/j/${code}`);
    await p.waitForSelector('#home-free', { visible: true });
    await p.type('#name', 'Lou');
    await p.click('#home-free');
    // Parcours d'une personne qui n'a rien installé.
    const installed = () => p.evaluate(() => [...document.querySelectorAll('#game-steps button')].find((x) => x.textContent === 'C’est installé').click());
    await p.click('#game-help summary');
    await p.waitForSelector('#game-steps a[download="extension-jam.zip"]', { visible: true });
    await Promise.all([p.waitForNavigation(), installed()]);
    await p.waitForSelector('#fix', { visible: true });
    assert.match(await p.$eval('#alert-text', (el) => el.textContent), /non détectée/);
    await p.click('#fix');
    await p.waitForSelector('#game-steps [role=alert]', { visible: true }); // cliqué trop tôt : on le lui dit
    await browser.installExtension(fileURLToPath(new URL('../extension', import.meta.url)));
    await Promise.all([p.waitForNavigation(), installed()]);
    await p.waitForSelector('#fix', { visible: true });
    assert.match(await p.$eval('#alert-text', (el) => el.textContent), /Extension installée/);
    await p.click('#fix');
    await p.waitForSelector('#game-toggle', { visible: true });
    console.log('Installation pas à pas validée.');
    assert.equal(await p.$eval('#game-toggle', (e) => e.ariaPressed), 'true', 'allumé d’office');
    await until('premier extrait visible', () => p.evaluate(() => [...document.querySelectorAll('#people li.on')].some((e) => e.textContent.includes('Lou (toi)'))));
    await p.evaluate(() => {
      window.visibilities = [];
      document.addEventListener('visibilitychange', () => window.visibilities.push(document.visibilityState));
    });
    await (await browser.newPage()).bringToFront();
    await until('onglet masqué', () => p.evaluate(() => document.hidden));
    for (const index of [2, 3, 1]) {
      const [id, name] = songs[index];
      if (index !== 2) await add(host, name); // ajout après le passage au second plan
      if (index === 1) await host.click('#skip'); // les deux premières transitions sont automatiques
      const result = await until(name, () => p.evaluate((id) => {
        const box = document.querySelector('#free-box');
        const link = box.querySelector('a:not([hidden])');
        const state = box.querySelector('span')?.textContent;
        if (document.hidden && link?.href.endsWith('/' + id) && /· 0:0[3-9]$/.test(state)) return state;
      }, id), 26000);
      console.log(name, 'en arrière-plan', result);
    }
    await host.click('#toggle');
    await until('fermeture du lecteur après la pause', () => p.evaluate(() =>
      document.querySelector('#free-box span')?.textContent.includes('arrêté')), 45000);
    await host.click('#toggle');
    await until('reprise dans le même onglet masqué', () => p.evaluate((id) => {
      const box = document.querySelector('#free-box');
      return document.hidden && box.querySelector('a:not([hidden])')?.href.endsWith('/' + id) &&
        /· 0:0[2-9]/.test(box.querySelector('span')?.textContent);
    }, songs[1][0]));
    console.log('Reprise après fermeture du document audio validée.');
    assert.deepEqual(await p.evaluate(() => window.visibilities), ['hidden']);
    await p.bringToFront();
    await p.click('#game-toggle');
    await add(host, 'One More');
    await host.click('#skip');
    await p.waitForSelector('#free-box iframe', { visible: true });
    await p.click('#leave');
    await p.waitForSelector('#home', { visible: true });
    assert.deepEqual(errors, []);
    console.log('Mode jeu et retour au lecteur habituel validés.');
  } finally { await browser.close(); }
}
