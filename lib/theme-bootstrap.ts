import { THEME_BOOTSTRAP_SCRIPT } from "./theme-bootstrap-script.js";

/**
 * Builds the pre-paint theme bootstrap script rendered inline by the root layout.
 *
 * The script runs before the app bundle loads, so it must stay self-contained.
 * It reads the saved theme from localStorage and falls back to the system
 * color-scheme preference; only light mode is written to the root element because
 * dark is the default palette. Keeping the string in a pure builder lets tests
 * execute the exact script shipped by app/layout.tsx.
 */
export function buildThemeBootstrapScript(): string {
  // The bytes live in lib/theme-bootstrap-script.js so the CSP config can hash them.
  return THEME_BOOTSTRAP_SCRIPT;
}
