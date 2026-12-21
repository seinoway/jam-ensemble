// Traduit la réponse d'Apple en une explication et une seule chose à faire.
export function verdict(r) {
  const say = (title, text) => ({ title, text });
  if (r.error === 'no-tab') return say('Apple Music n’est pas ouvert', 'Ouvre music.apple.com dans un onglet, puis revérifie.');
  if (r.error === 'signed-out') return say('Tu n’es pas connecté', 'Connecte-toi sur music.apple.com avec le même compte que dans ton appli, puis revérifie.');
  if (r.error) return say('Apple Music ne répond pas', 'Recharge l’onglet music.apple.com, attends qu’il s’affiche, puis revérifie.');
  if (r.account === true) {
    return r.child
      ? say('Apple considère ce compte comme un compte enfant', 'C’est Apple qui bloque, pas ton navigateur. L’organisateur du partage familial, ou l’assistance Apple, peut le changer.')
      : say('La restriction est activée sur ton compte', 'Apple répond que le contrôle parental du site est actif sur ce compte. Dans ses Réglages sur music.apple.com, désactive « Restrictions du contenu ». S’il paraît déjà désactivé, tu es peut-être sur un autre compte que dans ton appli.');
  }
  if (r.restricted) {
    return r.read
      ? say('Restriction par défaut de ton pays', 'Apple n’a aucun réglage pour ton compte, et bloque alors par défaut dans ton pays. Dans tes Réglages sur music.apple.com, active « Restrictions du contenu », choisis Explicite, puis désactive-le.')
      : say('Ton navigateur n’arrive pas à lire ton compte', 'L’onglet reste donc sur « restreint ». Coupe ton bloqueur de pub ou la protection du navigateur sur music.apple.com, recharge l’onglet, puis revérifie.');
  }
  if (r.before) return say('Débloqué', 'Ton compte autorise les titres explicites, mais l’onglet avait gardé l’ancien réglage. Il est à jour : recharge l’onglet Apple Music et relance ton titre.');
  if (r.lastError) return say('Ton compte est autorisé, mais la lecture échoue', 'La restriction n’est pas en cause. Copie les détails et envoie-les : ils disent ce qui bloque.');
  return say('Ton compte autorise les titres explicites', 'Rien ne bloque ici. Relance le titre dans le jam. S’il ne part pas, reviens vérifier : l’erreur sera notée dans les détails.');
}

const yes = (v) => (v === true ? 'oui' : v === false ? 'non' : 'inconnu');
export function details(r, version) {
  if (r.error) return `Jam ${version} · erreur ${r.error}${r.message ? ` (${r.message})` : ''}`;
  return [`Jam ${version}`, `pays ${r.country ?? 'inconnu'}`, `compte lu ${yes(r.read)} (${r.http ?? 'aucune réponse'})`, `restriction du compte ${yes(r.account)}`,
    `compte enfant ${yes(r.child)}`, `onglet restreint avant ${yes(r.before)}, maintenant ${yes(r.restricted)}`, `dernière erreur ${r.lastError ?? 'aucune'}`].join(' · ');
}
