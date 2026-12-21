// Clair ou sombre. Chargé avant l'affichage, pour éviter un flash blanc.
// Sans choix de la personne, on suit le réglage de son appareil.
(() => {
  const system = matchMedia('(prefers-color-scheme: dark)');
  const saved = () => { try { return localStorage.getItem('jam-theme'); } catch { return null; } };
  let choice = saved();
  const isDark = () => (choice ? choice === 'dark' : system.matches);
  const apply = () => {
    const dark = isDark();
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name=theme-color]').content = dark ? '#0B1024' : '#E3ECF8';
    const button = document.getElementById('theme');
    if (button) button.ariaLabel = button.title = dark ? 'Passer en mode clair' : 'Passer en mode sombre';
  };
  apply();
  system.addEventListener('change', apply);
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
