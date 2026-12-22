import { routing } from "@/i18n/routing";

export type AppLocale = (typeof routing.locales)[number];

export interface LocaleMeta {
  code: string;
  shortLabel: string;
  nativeLabel: string;
}

const KNOWN_LOCALE_META: Record<string, Omit<LocaleMeta, "code">> = {
  en: { shortLabel: "EN", nativeLabel: "English" },
  es: { shortLabel: "ES", nativeLabel: "Español" },
};

/**
 * Resolves a requested locale against the configured routing locales,
 * falling back to `routing.defaultLocale` for unsupported or empty values.
 */
export function resolveActiveLocale(locale: string | undefined | null): AppLocale {
  if (locale && (routing.locales as readonly string[]).includes(locale)) {
    return locale as AppLocale;
  }
  return routing.defaultLocale;
}

/**
 * Returns display metadata for every locale currently registered in `i18n/routing.ts`.
 */
export function getAvailableLocales(): LocaleMeta[] {
  return routing.locales.map((code) => {
    const known = KNOWN_LOCALE_META[code];
    return {
      code,
      shortLabel: known?.shortLabel ?? code.toUpperCase(),
      nativeLabel: known?.nativeLabel ?? code.toUpperCase(),
    };
  });
}

/**
 * Computes the next locale in `routing.locales` when cycling from `currentLocale`.
 */
export function getNextLocale(currentLocale: string | undefined | null): AppLocale {
  const active = resolveActiveLocale(currentLocale);
  const locales = routing.locales as readonly AppLocale[];
  if (locales.length <= 1) {
    return active;
  }
  const idx = locales.indexOf(active);
  return locales[(idx + 1) % locales.length] ?? routing.defaultLocale;
}

/**
 * Normalizes the target path and locale for switching languages.
 * Unknown target locales safely fall back to `routing.defaultLocale`.
 */
export function buildLocaleSwitchTarget(
  pathname: string | undefined | null,
  targetLocale: string | undefined | null
): { pathname: string; locale: AppLocale } {
  const locale = resolveActiveLocale(targetLocale);
  const rawPath = (pathname ?? "").trim();
  const normalizedPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  return {
    pathname: normalizedPath || "/",
    locale,
  };
}
