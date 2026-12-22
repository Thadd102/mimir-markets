import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { buildThemeBootstrapScript } from "@/lib/theme-bootstrap";
import { THEME_STORAGE_KEY } from "@/lib/theme";

const PREVIOUS_THEME_BOOTSTRAP_SCRIPT =
  "(function(){try{var t=localStorage.getItem('mimir-theme');" +
  "if(!t)t=window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark';" +
  "if(t==='light')document.documentElement.dataset.theme='light';}catch(e){}})();";

const SYSTEM_LIGHT_QUERY = "(prefers-color-scheme: light)";

type RunOptions = {
  stored?: string | null;
  systemPrefersLight?: boolean;
  storageThrows?: boolean;
};

function runThemeBootstrap(options: RunOptions = {}) {
  const dataset: { theme?: string } = {};
  const requestedKeys: string[] = [];
  const mediaQueries: string[] = [];

  const localStorage = {
    getItem(key: string) {
      requestedKeys.push(key);
      if (options.storageThrows) {
        throw new Error("localStorage is unavailable");
      }
      return options.stored ?? null;
    },
  };

  const window = {
    matchMedia(query: string) {
      mediaQueries.push(query);
      return { matches: options.systemPrefersLight ?? false };
    },
  };

  const document = { documentElement: { dataset } };

  let thrown: unknown;
  try {
    runInNewContext(buildThemeBootstrapScript(), {
      window,
      document,
      localStorage,
    });
  } catch (error) {
    thrown = error;
  }

  return { dataset, thrown, requestedKeys, mediaQueries };
}

test("buildThemeBootstrapScript matches the previous inline script byte-for-byte", () => {
  assert.equal(buildThemeBootstrapScript(), PREVIOUS_THEME_BOOTSTRAP_SCRIPT);
});

test("stored light preference applies the light theme without consulting the system preference", () => {
  const result = runThemeBootstrap({
    stored: "light",
    systemPrefersLight: false,
  });

  assert.equal(result.thrown, undefined);
  assert.equal(result.dataset.theme, "light");
  assert.deepEqual(result.requestedKeys, [THEME_STORAGE_KEY]);
  assert.deepEqual(result.mediaQueries, []);
});

test("stored dark preference leaves the default dark palette even when the system prefers light", () => {
  const result = runThemeBootstrap({
    stored: "dark",
    systemPrefersLight: true,
  });

  assert.equal(result.thrown, undefined);
  assert.equal(result.dataset.theme, undefined);
  assert.deepEqual(result.requestedKeys, [THEME_STORAGE_KEY]);
  assert.deepEqual(result.mediaQueries, []);
});

test("missing stored preference applies light when the system prefers light", () => {
  const result = runThemeBootstrap({
    stored: null,
    systemPrefersLight: true,
  });

  assert.equal(result.thrown, undefined);
  assert.equal(result.dataset.theme, "light");
  assert.deepEqual(result.requestedKeys, [THEME_STORAGE_KEY]);
  assert.deepEqual(result.mediaQueries, [SYSTEM_LIGHT_QUERY]);
});

test("missing stored preference leaves dark when the system prefers dark", () => {
  const result = runThemeBootstrap({
    stored: null,
    systemPrefersLight: false,
  });

  assert.equal(result.thrown, undefined);
  assert.equal(result.dataset.theme, undefined);
  assert.deepEqual(result.requestedKeys, [THEME_STORAGE_KEY]);
  assert.deepEqual(result.mediaQueries, [SYSTEM_LIGHT_QUERY]);
});

test("blocked localStorage is swallowed and leaves the default theme without throwing", () => {
  const result = runThemeBootstrap({
    storageThrows: true,
    systemPrefersLight: true,
  });

  assert.equal(result.thrown, undefined);
  assert.equal(result.dataset.theme, undefined);
  assert.deepEqual(result.requestedKeys, [THEME_STORAGE_KEY]);
  assert.deepEqual(result.mediaQueries, []);
});

test("root layout renders the shared builder instead of duplicating the inline script", () => {
  const layoutSource = readFileSync(join(process.cwd(), "app/layout.tsx"), "utf8");

  assert.match(
    layoutSource,
    /import \{ buildThemeBootstrapScript \} from "@\/lib\/theme-bootstrap";/,
  );
  assert.match(layoutSource, /__html: buildThemeBootstrapScript\(\)/);
  assert.equal(layoutSource.includes("localStorage.getItem"), false);
});
