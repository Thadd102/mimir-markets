import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { routing, resolveCountdownLocale } from "../../i18n/routing";
import { deepMerge } from "../../i18n/request";
import { checkLocale } from "../../lib/locale-completeness";
import {
  buildLocaleSwitchTarget,
  getAvailableLocales,
  getNextLocale,
  resolveActiveLocale,
} from "../../lib/locale-switcher";

const ROOT = process.cwd();

test("routing registers both en and es with en as defaultLocale", () => {
  assert.deepEqual([...routing.locales], ["en", "es"]);
  assert.equal(routing.defaultLocale, "en");
  assert.equal(routing.localePrefix, "always");
});

test("bundled messages/es.json passes strict completeness check against messages/en.json", () => {
  const en = JSON.parse(
    readFileSync(join(ROOT, "messages", "en.json"), "utf8")
  ) as Record<string, unknown>;
  const es = JSON.parse(
    readFileSync(join(ROOT, "messages", "es.json"), "utf8")
  ) as Record<string, unknown>;

  const result = checkLocale(en, "es", es);
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.extra, []);
  assert.equal(result.hasFundedViolation, false);
});

test("resolveCountdownLocale accepts en and es and falls back to en for unsupported locales", () => {
  assert.equal(resolveCountdownLocale("en"), "en");
  assert.equal(resolveCountdownLocale("es"), "es");
  assert.equal(resolveCountdownLocale("fr"), "en");
  assert.equal(resolveCountdownLocale("de"), "en");
  assert.equal(resolveCountdownLocale(""), "en");
  assert.equal(resolveCountdownLocale(undefined), "en");
  assert.equal(resolveCountdownLocale(null), "en");
});

test("deepMerge preserves English fallback keys when a locale catalogue is partial", () => {
  const english = {
    common: { connect: "Connect", loading: "Loading..." },
    header: { explore: "Explore", challenge: "Challenge" },
  };
  const partialSpanish = {
    common: { connect: "Conectar" },
  };

  const merged = deepMerge(english, partialSpanish);
  assert.deepEqual(merged, {
    common: { connect: "Conectar", loading: "Loading..." },
    header: { explore: "Explore", challenge: "Challenge" },
  });
});

test("deepMerge handles null, undefined, and array boundaries safely", () => {
  assert.deepEqual(deepMerge(null, { a: 1 }), { a: 1 });
  assert.deepEqual(deepMerge({ a: 1 }, undefined), { a: 1 });
  assert.deepEqual(deepMerge({ items: ["a", "b"] }, { items: ["x"] }), {
    items: ["x"],
  });
});

test("LanguageSwitcher helpers expose EN and ES metadata from routing.locales", () => {
  const locales = getAvailableLocales();
  assert.deepEqual(locales, [
    { code: "en", shortLabel: "EN", nativeLabel: "English" },
    { code: "es", shortLabel: "ES", nativeLabel: "Español" },
  ]);
});

test("resolveActiveLocale and getNextLocale handle supported and unsupported locales", () => {
  assert.equal(resolveActiveLocale("en"), "en");
  assert.equal(resolveActiveLocale("es"), "es");
  assert.equal(resolveActiveLocale("pt"), "en");
  assert.equal(resolveActiveLocale(""), "en");
  assert.equal(resolveActiveLocale(null), "en");
  assert.equal(resolveActiveLocale(undefined), "en");

  assert.equal(getNextLocale("en"), "es");
  assert.equal(getNextLocale("es"), "en");
  assert.equal(getNextLocale("unsupported"), "es");
});

test("buildLocaleSwitchTarget preserves route path and falls back for unsupported target locales", () => {
  assert.deepEqual(buildLocaleSwitchTarget("/explorer", "es"), {
    pathname: "/explorer",
    locale: "es",
  });
  assert.deepEqual(buildLocaleSwitchTarget("/vs/42", "en"), {
    pathname: "/vs/42",
    locale: "en",
  });
  // Boundary cases: missing leading slash, unsupported locale, empty/nullish path
  assert.deepEqual(buildLocaleSwitchTarget("dashboard", "fr"), {
    pathname: "/dashboard",
    locale: "en",
  });
  assert.deepEqual(buildLocaleSwitchTarget("", "es"), {
    pathname: "/",
    locale: "es",
  });
  assert.deepEqual(buildLocaleSwitchTarget(null, undefined), {
    pathname: "/",
    locale: "en",
  });
});

test("Header mounts LanguageSwitcher so users can switch between routed locales", () => {
  const headerSource = readFileSync(
    join(ROOT, "components", "Header.tsx"),
    "utf8"
  );
  assert.match(headerSource, /import\s+\{\s*LanguageSwitcher\s*\}\s+from\s+"@\/components\/LanguageSwitcher"/);
  assert.match(headerSource, /<LanguageSwitcher\b/);
});
