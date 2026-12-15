export type Language = "vi" | "en" | "zh";

export const SUPPORTED_LANGUAGES: readonly Language[] = ["vi", "en", "zh"] as const;

export const LANGUAGE_LABELS: Record<Language, { short: string; native: string }> = {
  vi: { short: "VI", native: "Tiếng Việt" },
  en: { short: "EN", native: "English" },
  zh: { short: "中文", native: "简体中文" },
};
