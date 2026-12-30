import React from "react";
import { Link } from "react-router-dom";
import { ArrowLeft, UserCircle, LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { PublicGroupSwitcher } from "@/components/PublicGroupSwitcher";
import { PublicLanguageSwitcher } from "@/components/PublicLanguageSwitcher";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SportBackdrop } from "@/components/SportBackdrop";
import { useGroup } from "@/contexts/GroupContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { cn } from "@/lib/utils";

type ShellMaxWidth = "md" | "lg" | "2xl" | "4xl" | "5xl";
type ShellVariant = "pearl" | "dark";

interface PublicPageShellProps {
  children: React.ReactNode;
  backTo?: string;
  backLabel?: string;
  currentSubPath?: string;
  showGroupSwitcher?: boolean;
  maxWidth?: ShellMaxWidth;
  variant?: ShellVariant;
  centered?: boolean;
  topBarExtra?: React.ReactNode;
  className?: string;
  contentClassName?: string;
}

const MAX_WIDTH_CLASS: Record<ShellMaxWidth, string> = {
  md: "max-w-md",
  lg: "max-w-lg",
  "2xl": "max-w-2xl",
  "4xl": "max-w-4xl",
  "5xl": "max-w-5xl",
};

/**
 * Shared responsive layout shell for all public pages under /g/:groupId/public.
 * Provides a consistent top bar (optional Back link + Group & Language switchers)
 * and fluid mobile-to-desktop container sizing.
 */
export const PublicPageShell: React.FC<PublicPageShellProps> = ({
  children,
  backTo,
  backLabel,
  currentSubPath = "public",
  showGroupSwitcher = true,
  maxWidth = "5xl",
  variant = "pearl",
  centered = false,
  topBarExtra,
  className,
  contentClassName,
}) => {
  const { t } = useLanguage();
  const { group } = useGroup();
  const { user } = useAuth();
  const isDark = variant === "dark";

  return (
    <div
      className={cn(
        "relative min-h-screen flex flex-col overflow-x-clip",
        isDark
          ? "bg-slate-950 text-slate-100"
          : "bg-gradient-surface text-foreground",
        className
      )}
    >
      <SportBackdrop group={group} isDarkShell={isDark} />
      <header
        className={cn(
          "sticky top-0 z-30 border-b backdrop-blur-md",
          isDark
            ? "bg-slate-950/80 border-slate-800/80"
            : "bg-background/80 border-border/80"
        )}
      >
        <div
          className={cn(
            "mx-auto w-full px-3 sm:px-6 h-14 flex items-center justify-between gap-2 min-w-0",
            MAX_WIDTH_CLASS[maxWidth]
          )}
        >
          <div className="flex items-center gap-2 min-w-0 shrink-0">
            {backTo && (
              <Button
                asChild
                variant="ghost"
                size="sm"
                className={cn(
                  "-ml-2 gap-1 px-2 sm:px-2.5 shrink-0",
                  isDark
                    ? "text-slate-300 hover:text-white hover:bg-slate-800/70"
                    : "text-muted-foreground hover:text-foreground hover:bg-accent"
                )}
              >
                <Link to={backTo}>
                  <ArrowLeft className="h-4 w-4 shrink-0" />
                  <span className="hidden min-[420px]:inline truncate max-w-[100px] sm:max-w-none">
                    {backLabel || t("publicElo.backToHome")}
                  </span>
                </Link>
              </Button>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1 justify-end">
            {topBarExtra}
            {showGroupSwitcher && (
              <PublicGroupSwitcher
                currentSubPath={currentSubPath}
                variant={isDark ? "on-primary" : "default"}
              />
            )}
            <PublicLanguageSwitcher variant={isDark ? "on-primary" : "default"} />
            <ThemeToggle variant={isDark ? "on-primary" : "default"} />
            <Button
              asChild
              variant="ghost"
              size="icon"
              className={cn(
                "h-8 w-8 shrink-0",
                isDark
                  ? "text-slate-200 hover:text-white hover:bg-slate-800/70"
                  : "text-muted-foreground hover:text-foreground hover:bg-accent"
              )}
              title={user ? "Tài khoản của tôi" : "Đăng nhập"}
            >
              <Link to={user ? "/me" : "/login"} aria-label={user ? "Tài khoản của tôi" : "Đăng nhập"}>
                {user ? <UserCircle className="h-4 w-4" /> : <LogIn className="h-4 w-4" />}
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <main
        className={cn(
          "relative z-10 flex-1 w-full mx-auto px-3 sm:px-6 py-5 sm:py-8",
          MAX_WIDTH_CLASS[maxWidth],
          centered && "flex flex-col items-center justify-center",
          contentClassName
        )}
      >
        {children}
      </main>
    </div>
  );
};
