import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { LanguageOption, TonePreset } from "../types";
import { branding, resolveBrandingText } from "../utils/branding";
import { STORAGE_KEYS } from "../utils/preferences";
import { safeGetStorageItem, safeSetStorageItem } from "../utils/safeStorage";
import en from "./locales/en.json";
import ja from "./locales/ja.json";

export type Messages = typeof en;

export const SUPPORTED_LOCALES = [
  { code: "en", label: "English" },
  { code: "ja", label: "日本語" },
] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number]["code"];

// Compile-time guarantee that every locale matches the English schema.
export const LOCALE_MESSAGES: Record<Locale, Messages> = {
  en,
  ja,
};

export function isSupportedLocale(value: string | null | undefined): value is Locale {
  if (!value) return false;
  return SUPPORTED_LOCALES.some((item) => item.code === value);
}

export function detectInitialLocale(
  savedLocale?: string | null,
  browserLanguages?: readonly string[],
): Locale {
  if (isSupportedLocale(savedLocale)) {
    return savedLocale;
  }

  const candidates =
    browserLanguages ??
    (typeof navigator !== "undefined"
      ? navigator.languages?.length
        ? navigator.languages
        : [navigator.language]
      : []);

  for (const raw of candidates) {
    const normalized = raw.trim().toLowerCase();
    if (!normalized) continue;
    if (isSupportedLocale(normalized)) {
      return normalized;
    }
    const base = normalized.split("-")[0];
    if (isSupportedLocale(base)) {
      return base;
    }
  }

  return "en";
}

export function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = params[key];
    return value === undefined ? match : String(value);
  });
}

export function formatRelativeTimestamp(iso: string, locale: Locale, nowMs = Date.now()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const msg = LOCALE_MESSAGES[locale].history;
  const diffMs = nowMs - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return msg.justNow;
  if (diffMin < 60) return interpolate(msg.minutesAgo, { count: diffMin });
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return interpolate(msg.hoursAgo, { count: diffHour });
  return date.toLocaleDateString(locale, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  messages: Messages;
  formatNumber: (value: number) => string;
  formatRelativeTime: (iso: string) => string;
  localizeLanguage: (lang: LanguageOption) => LanguageOption;
  localizeLanguageShort: (code: string, fallback?: string) => string;
  localizeTone: (tone: TonePreset) => TonePreset;
  localizeToneLabel: (toneId: string, fallback?: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => {
    return detectInitialLocale(safeGetStorageItem(STORAGE_KEYS.locale));
  });

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    safeSetStorageItem(STORAGE_KEYS.locale, next);
  }, []);

  const messages = LOCALE_MESSAGES[locale];

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
      document.title = resolveBrandingText(branding.title, locale, messages.app.title);
    }
  }, [locale, messages.app.title]);

  const value = useMemo<I18nContextValue>(() => {
    const langMap = messages.languages as Record<string, string>;
    const langShortMap = messages.languagesShort as Record<string, string>;
    const toneMap = messages.tones as Record<string, { label: string; description: string }>;

    return {
      locale,
      setLocale,
      messages,
      formatNumber: (n: number) => n.toLocaleString(locale),
      formatRelativeTime: (iso: string) => formatRelativeTimestamp(iso, locale),
      localizeLanguage: (lang: LanguageOption) => ({
        ...lang,
        label: langMap[lang.code] ?? lang.label,
      }),
      localizeLanguageShort: (code: string, fallback?: string) =>
        langShortMap[code] ?? langMap[code] ?? fallback ?? code,
      localizeTone: (tone: TonePreset) => {
        const localized = toneMap[tone.id];
        if (!localized) return tone;
        return {
          ...tone,
          label: localized.label,
          description: localized.description,
        };
      },
      localizeToneLabel: (toneId: string, fallback?: string) =>
        toneMap[toneId]?.label ?? fallback ?? toneId,
    };
  }, [locale, setLocale, messages]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within an I18nProvider");
  }
  return ctx;
}
