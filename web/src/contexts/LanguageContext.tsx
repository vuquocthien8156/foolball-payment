import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Language } from "@/i18n/types";
import { getInitialLanguage, getIntlLocale, LANGUAGE_STORAGE_KEY } from "@/i18n/detect";
import { TranslationDict, vi } from "@/i18n/vi";
import { en } from "@/i18n/en";
import { zh } from "@/i18n/zh";

type JoinDot<K, P> = K extends string
  ? P extends string
    ? `${K}.${P}`
    : never
  : never;

type NestedKeys<T> = {
  [K in keyof T]: T[K] extends string
    ? K & string
    : JoinDot<K & string, NestedKeys<T[K]>>;
}[keyof T];

export type TranslationKey = NestedKeys<TranslationDict>;

const DICTIONARIES: Record<Language, TranslationDict> = { vi, en, zh };

function getNestedValue(obj: unknown, path: string): string {
  const parts = path.split(".");
  let current: any = obj;
  for (const part of parts) {
    if (current && typeof current === "object" && part in current) {
      current = current[part];
    } else {
      return path;
    }
  }
  return typeof current === "string" ? current : path;
}

function interpolate(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) =>
    params[key] !== undefined ? String(params[key]) : `{{${key}}}`
  );
}

interface LanguageContextValue {
  lang: Language;
  setLang: (lang: Language) => void;
  intlLocale: string;
  t: (key: TranslationKey, params?: Record<string, string | number>) => string;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

export const LanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Language>(() => getInitialLanguage());

  const setLang = useCallback((nextLang: Language) => {
    setLangState(nextLang);
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(LANGUAGE_STORAGE_KEY, nextLang);
      } catch {
        // Ignore storage errors
      }
    }
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang === "zh" ? "zh-CN" : lang;
    }
  }, [lang]);

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) => {
      const dict = DICTIONARIES[lang] || DICTIONARIES.vi;
      const raw = getNestedValue(dict, key);
      return interpolate(raw, params);
    },
    [lang]
  );

  const value = useMemo<LanguageContextValue>(
    () => ({
      lang,
      setLang,
      intlLocale: getIntlLocale(lang),
      t,
    }),
    [lang, setLang, t]
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
};

export function useLanguage(): LanguageContextValue {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    throw new Error("useLanguage must be used within a LanguageProvider");
  }
  return ctx;
}
