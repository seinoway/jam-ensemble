// Confie à l'extension Jam le compte Spotify connecté sur ce site.
import { extensionCommand, hasExtension } from './apple.js';

const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function say(text, button) {
  $('text').textContent = text;
  $('go').hidden = !button;
  if (button) $('go').textContent = button;
}
$('go').onclick = () => { location.href = '/auth/spotify/login?extension=1'; };

async function link() {
  for (let i = 0; i < 20 && !hasExtension(); i++) await wait(100);
  if (!hasExtension()) return say('L’extension Jam n’est pas active dans ce navigateur.');
  const { flash, spotifyReady, spotifyConnected } = await (await fetch('/api/config')).json();
  if (!spotifyReady) return say('Spotify n’est pas encore activé sur ce site.');
  if (flash?.error) return say(flash.error, 'Réessayer');
  if (!spotifyConnected) return say('L’extension pourra lancer la musique du jam dans ton app Spotify. Il faut Spotify Premium.', 'Continuer avec Spotify');
  const { token, error } = await (await fetch('/api/extension-link', { method: 'POST' })).json();
  const r = token ? await extensionCommand('spotify', { token }) : { message: error };
  if (!r.ok) return say(r.message ?? 'La connexion n’a pas marché.', 'Réessayer');
  $('title').textContent = 'Spotify est relié';
  return say('Tu es dans le jam. Tu peux fermer cet onglet. Garde ton app Spotify ouverte.');
}
link().catch(() => say('Le site ne répond pas. Recharge cette page.'));
