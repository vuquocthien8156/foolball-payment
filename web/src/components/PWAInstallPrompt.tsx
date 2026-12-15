import React, { useState } from "react";
import { usePWAInstall } from "@/contexts/PWAInstallContext";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Download,
  Share,
  PlusSquare,
  Smartphone,
  Laptop,
  Check,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useLanguage } from "@/contexts/LanguageContext";

interface PWAInstallPromptProps {
  variant?: "banner" | "button";
  className?: string;
  label?: string;
}

export const PWAInstallPrompt: React.FC<PWAInstallPromptProps> = ({
  variant = "banner",
  className,
  label,
}) => {
  const { t } = useLanguage();
  const resolvedLabel = label ?? t("pwa.defaultLabel");
  const {
    canInstall,
    isIOS,
    showIOSGuide,
    setShowIOSGuide,
    showDesktopGuide,
    setShowDesktopGuide,
    installPWA,
  } = usePWAInstall();

  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem("pwa_prompt_dismissed") === "1";
    } catch {
      return false;
    }
  });

  const handleDismiss = () => {
    setDismissed(true);
    try {
      sessionStorage.setItem("pwa_prompt_dismissed", "1");
    } catch {
      // Ignore sessionStorage errors
    }
  };

  // If already installed in standalone mode, do not render
  if (!canInstall) return null;

  return (
    <>
      {variant === "button" && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={installPWA}
          className={cn(
            "gap-1.5 font-medium border-primary/30 text-primary hover:bg-primary/5 hover:text-primary transition-all",
            className
          )}
        >
          <Download className="h-4 w-4" />
          <span>{resolvedLabel}</span>
        </Button>
      )}

      {variant === "banner" && !dismissed && (
        <div
          className={cn(
            "relative overflow-hidden rounded-xl border border-primary/25 bg-gradient-to-r from-primary/10 via-background to-primary/5 p-3.5 shadow-sm transition-all",
            className
          )}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm">
                <Smartphone className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h4 className="text-sm font-semibold tracking-tight text-foreground truncate">
                  {t("pwa.bannerTitle")}
                </h4>
                <p className="text-xs text-muted-foreground line-clamp-1">
                  {t("pwa.bannerSubtitle")}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <Button
                type="button"
                size="sm"
                onClick={installPWA}
                className="h-8 gap-1.5 px-3 text-xs font-semibold shadow-sm"
              >
                <Download className="h-3.5 w-3.5" />
                <span>{t("pwa.installBtn")}</span>
              </Button>
              <button
                type="button"
                onClick={handleDismiss}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                aria-label={t("pwa.closeLabel")}
                title={t("pwa.closeTitle")}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* iOS Safari Installation Guide Modal */}
      <Dialog open={showIOSGuide} onOpenChange={setShowIOSGuide}>
        <DialogContent className="max-w-md p-6">
          <DialogHeader className="text-left">
            <DialogTitle className="flex items-center gap-2 text-lg font-bold">
              <Smartphone className="h-5 w-5 text-primary" />
              {t("pwa.iosTitle")}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              {t("pwa.iosDesc")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5 py-2 text-sm">
            <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                1
              </span>
              <div className="space-y-1">
                <p className="font-semibold text-foreground">
                  {t("pwa.iosStep1Title")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("pwa.iosStep1Body")}{" "}
                  <Share className="inline-block h-3.5 w-3.5 text-blue-500 align-middle" />
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                2
              </span>
              <div className="space-y-1">
                <p className="font-semibold text-foreground">
                  {t("pwa.iosStep2Title")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("pwa.iosStep2Body")}{" "}
                  <PlusSquare className="inline-block h-3.5 w-3.5 text-foreground align-middle" />
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-lg border bg-muted/40 p-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                3
              </span>
              <div className="space-y-1">
                <p className="font-semibold text-foreground">{t("pwa.iosStep3Title")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("pwa.iosStep3Body")}
                </p>
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button
              className="w-full"
              onClick={() => setShowIOSGuide(false)}
            >
              <Check className="mr-1.5 h-4 w-4" />
              {t("pwa.understood")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Desktop / Fallback Guide Modal */}
      <Dialog open={showDesktopGuide} onOpenChange={setShowDesktopGuide}>
        <DialogContent className="max-w-md p-6">
          <DialogHeader className="text-left">
            <DialogTitle className="flex items-center gap-2 text-lg font-bold">
              <Laptop className="h-5 w-5 text-primary" />
              {t("pwa.desktopTitle")}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              {t("pwa.desktopDesc")}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-2 text-sm">
            <div className="rounded-lg border bg-muted/40 p-3 space-y-1.5">
              <p className="font-semibold text-xs uppercase tracking-wider text-primary">
                {t("pwa.desktopWay1Title")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("pwa.desktopWay1Body")}
              </p>
            </div>

            <div className="rounded-lg border bg-muted/40 p-3 space-y-1.5">
              <p className="font-semibold text-xs uppercase tracking-wider text-primary">
                {t("pwa.desktopWay2Title")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("pwa.desktopWay2Body")}
              </p>
            </div>
          </div>

          <DialogFooter>
            <Button
              className="w-full"
              onClick={() => setShowDesktopGuide(false)}
            >
              <Check className="mr-1.5 h-4 w-4" />
              {t("pwa.understood")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};
