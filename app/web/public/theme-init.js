// Applies the stored theme choice before first paint, so a reader who forced light or dark never sees the
// other palette flash. Same key and rule as src/lib/theme.ts. A plain same-origin file: the production
// CSP allows no inline script.
(function () {
  try {
    var stored = window.localStorage.getItem("earnings-theme");
    if (stored === "light" || stored === "dark") document.documentElement.setAttribute("data-theme", stored);
  } catch {
    // Storage is blocked: follow the system setting.
  }
})();
