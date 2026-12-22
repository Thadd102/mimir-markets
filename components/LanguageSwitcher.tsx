"use client";

import { useLocale } from "next-intl";
import { usePathname, useRouter } from "@/i18n/navigation";
import {
  buildLocaleSwitchTarget,
  getAvailableLocales,
  resolveActiveLocale,
} from "@/lib/locale-switcher";

export function LanguageSwitcher({ className = "" }: { className?: string }) {
  const rawLocale = useLocale();
  const pathname = usePathname();
  const router = useRouter();

  const locales = getAvailableLocales();
  if (locales.length <= 1) {
    return null;
  }

  const activeLocale = resolveActiveLocale(rawLocale);

  function handleSelect(targetCode: string) {
    if (targetCode === activeLocale) return;
    const target = buildLocaleSwitchTarget(pathname, targetCode);
    router.replace(target.pathname, { locale: target.locale });
  }

  return (
    <div
      role="group"
      aria-label="Language"
      className={`inline-flex h-9 items-center border border-pv-ink/[0.14] bg-transparent p-0.5 font-mono text-[11px] font-bold uppercase tracking-wider ${className}`}
    >
      {locales.map((item) => {
        const isActive = item.code === activeLocale;
        return (
          <button
            key={item.code}
            type="button"
            onClick={() => handleSelect(item.code)}
            aria-pressed={isActive}
            aria-label={`Switch language to ${item.nativeLabel}`}
            title={item.nativeLabel}
            className={`px-2 py-1 leading-none transition-colors duration-150 focus-ring ${
              isActive
                ? "bg-pv-ink/[0.12] text-pv-text"
                : "text-pv-muted hover:text-pv-text"
            }`}
          >
            {item.shortLabel}
          </button>
        );
      })}
    </div>
  );
}
