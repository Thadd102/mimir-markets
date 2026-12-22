/*
 * The pre-paint theme bootstrap script, as plain CommonJS so lib/csp-config.js
 * (loaded by next.config.js) can hash the exact bytes app/layout.tsx renders.
 * lib/theme-bootstrap.ts returns this string; edit it only here, and update the
 * pinned hash in tests/node/security-headers.test.ts in the same change.
 */
const THEME_STORAGE_KEY = "mimir-theme";

const THEME_BOOTSTRAP_SCRIPT =
  "(function(){try{var t=localStorage.getItem('" +
  THEME_STORAGE_KEY +
  "');" +
  "if(!t)t=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';" +
  "if(t==='light')document.documentElement.dataset.theme='light';}catch(e){}})();";

module.exports = { THEME_STORAGE_KEY, THEME_BOOTSTRAP_SCRIPT };
