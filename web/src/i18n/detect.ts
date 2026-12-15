import { Language, SUPPORTED_LANGUAGES } from "./types";

export const LANGUAGE_STORAGE_KEY = "bun_pay_public_lang";

export function isSupportedLanguage(value: unknown): value is Language {
  return typeof value === "string" && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}

/**
 * Detect user language from browser/device settings.
 * Maps zh* -> "zh", en* -> "en", vi* -> "vi", with "vi" as default fallback.
 */
export function detectDeviceLanguage(): Language {
  if (typeof navigator === "undefined") return "vi";

  const candidates: string[] = [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    candidates.push(...navigator.languages);
  }
  if (navigator.language) {
    candidates.push(navigator.language);
  }

  for (const raw of candidates) {
    const code = raw.trim().toLowerCase();
    if (!code) continue;
    if (code.startsWith("zh")) return "zh";
    if (code.startsWith("en")) return "en";
    if (code.startsWith("vi")) return "vi";
  }

  return "vi";
}

export function getInitialLanguage(): Language {
  if (typeof localStorage !== "undefined") {
    try {
      const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY);
      if (isSupportedLanguage(saved)) return saved;
    } catch {
      // Ignore storage errors
    }
  }
  return detectDeviceLanguage();
}

export function getIntlLocale(lang: Language): string {
  if (lang === "en") return "en-GB";
  if (lang === "zh") return "zh-CN";
  return "vi-VN";
}
