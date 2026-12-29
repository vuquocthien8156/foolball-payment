import React from "react";
import { useLanguage } from "@/contexts/LanguageContext";
import { LANGUAGE_LABELS, Language, SUPPORTED_LANGUAGES } from "@/i18n/types";
import { cn } from "@/lib/utils";
import { Globe } from "lucide-react";

interface PublicLanguageSwitcherProps {
  variant?: "default" | "on-primary";
  className?: string;
}

export const PublicLanguageSwitcher: React.FC<PublicLanguageSwitcherProps> = ({
  variant = "default",
  className,
}) => {
  const { lang, setLang, t } = useLanguage();

  return (
    <div
      role="group"
      aria-label={t("common.language")}
      className={cn(
        "inline-flex items-center gap-0.5 p-0.5 rounded-full text-[11px] font-semibold transition-all shrink-0 h-8",
        variant === "on-primary"
          ? "bg-white/15 border border-white/20 backdrop-blur-sm text-white"
          : "bg-background/90 border border-border/80 text-foreground shadow-xs",
        className
      )}
    >
      <Globe
        className={cn(
          "hidden sm:block h-3.5 w-3.5 ml-1.5 mr-0.5 shrink-0 opacity-80",
          variant === "on-primary" ? "text-white" : "text-muted-foreground"
        )}
      />
      {SUPPORTED_LANGUAGES.map((code: Language) => {
        const active = lang === code;
        return (
          <button
            key={code}
            type="button"
            onClick={() => setLang(code)}
            title={LANGUAGE_LABELS[code].native}
            aria-pressed={active}
            className={cn(
              "px-1.5 sm:px-2 py-1 rounded-full transition-all leading-none cursor-pointer",
              active
                ? variant === "on-primary"
                  ? "bg-white text-primary shadow-xs"
                  : "bg-primary text-primary-foreground shadow-xs"
                : variant === "on-primary"
                  ? "text-white/80 hover:text-white hover:bg-white/10"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/60"
            )}
          >
            {LANGUAGE_LABELS[code].short}
          </button>
        );
      })}
    </div>
  );
};
