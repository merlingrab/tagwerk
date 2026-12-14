// Läuft vor dem ersten Zeichnen, damit die App im Dark Mode nicht hell aufblitzt.
(() => {
  const system = matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    const choice = localStorage.getItem('tagwerk-theme') || 'auto';
    const dark = choice === 'dark' || (choice === 'auto' && system.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name="theme-color"]').content = dark ? '#0b161b' : '#eef3f5';
  };
  system.addEventListener('change', apply);
  window.applyTheme = apply;
  apply();
})();
