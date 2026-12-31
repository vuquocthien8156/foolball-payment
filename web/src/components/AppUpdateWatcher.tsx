import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useLanguage } from "@/contexts/LanguageContext";

const UPDATE_TOAST_ID = "app-update-available";
const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const CHUNK_RELOAD_KEY = "bun_pay_chunk_reload_at";
const CHUNK_RELOAD_COOLDOWN_MS = 30 * 1000;

const COPY = {
  vi: {
    title: "Đã có phiên bản mới",
    description: "Tải lại trang để dùng các tính năng mới nhất.",
    action: "Tải lại",
  },
  en: {
    title: "New version available",
    description: "Reload to get the latest features.",
    action: "Reload",
  },
  zh: {
    title: "发现新版本",
    description: "刷新页面以使用最新功能。",
    action: "刷新",
  },
} as const;

export const AppUpdateWatcher = () => {
  const { lang } = useLanguage();
  const langRef = useRef(lang);

  useEffect(() => {
    langRef.current = lang;
  }, [lang]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handlePreloadError = (event: Event) => {
      event.preventDefault();
      try {
        const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || "0");
        if (Date.now() - last < CHUNK_RELOAD_COOLDOWN_MS) return;
        sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
      } catch {
        // Ignore storage errors and reload once anyway.
      }
      window.location.reload();
    };

    window.addEventListener("vite:preloadError", handlePreloadError);

    if (!("serviceWorker" in navigator)) {
      return () => {
        window.removeEventListener("vite:preloadError", handlePreloadError);
      };
    }

    let hadController = Boolean(navigator.serviceWorker.controller);

    const handleControllerChange = () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      const copy = COPY[langRef.current] || COPY.vi;
      toast(copy.title, {
        id: UPDATE_TOAST_ID,
        description: copy.description,
        duration: Infinity,
        action: {
          label: copy.action,
          onClick: () => window.location.reload(),
        },
      });
    };

    const checkForUpdate = () => {
      navigator.serviceWorker
        .getRegistration("/")
        .then((reg) => reg?.update())
        .catch(() => {
          // Ignore transient offline/network errors.
        });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        checkForUpdate();
      }
    };

    navigator.serviceWorker.addEventListener("controllerchange", handleControllerChange);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    const intervalId = window.setInterval(checkForUpdate, UPDATE_CHECK_INTERVAL_MS);

    return () => {
      window.removeEventListener("vite:preloadError", handlePreloadError);
      navigator.serviceWorker.removeEventListener("controllerchange", handleControllerChange);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.clearInterval(intervalId);
    };
  }, []);

  return null;
};
