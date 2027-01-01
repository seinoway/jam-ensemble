// Clair ou sombre. Chargé avant l'affichage, pour éviter un flash blanc.
// Sans choix de la personne, on suit le réglage de son appareil.
(() => {
  const system = matchMedia('(prefers-color-scheme: dark)');
  const saved = () => { try { return localStorage.getItem('jam-theme'); } catch { return null; } };
  let choice = saved();
  const isDark = () => (choice ? choice === 'dark' : system.matches);
  const root = document.documentElement;
  // Couleur de la barre du navigateur, [clair, sombre], selon l'habillage.
  const BARS = { spotify: ['#000000', '#000000'], apple: ['#F2F2F5', '#000000'] };
  // Habillage du service écouté : retrouvé tout de suite quand on recharge la page du jam.
  try {
    const look = location.pathname.startsWith('/j/') && sessionStorage.getItem('jam-look');
    if (look && BARS[look]) root.dataset.service = look;
  } catch { /* navigation privée */ }
  const apply = () => {
    const dark = isDark();
    root.dataset.theme = dark ? 'dark' : 'light';
    const home = document.getElementById('room')?.hidden; // l'accueil est toujours noir
    document.querySelector('meta[name=theme-color]').content = home ? '#000000' : (BARS[root.dataset.service] ?? ['#E3ECF8', '#0B1024'])[dark ? 1 : 0];
    const button = document.getElementById('theme');
    if (button) button.ariaLabel = button.title = dark ? 'Passer en mode clair' : 'Passer en mode sombre';
  };
  apply();
  system.addEventListener('change', apply);
  document.addEventListener('jam-look', apply);
  addEventListener('storage', (e) => { if (e.key === 'jam-theme') { choice = e.newValue; apply(); } });
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    document.getElementById('theme').onclick = () => {
      choice = isDark() ? 'light' : 'dark';
      try { localStorage.setItem('jam-theme', choice); } catch { /* navigation privée */ }
      apply();
    };
  });
})();
