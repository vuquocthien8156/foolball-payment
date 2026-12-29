import { useCallback, useEffect, useState } from "react";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { getApiBaseUrl } from "@/lib/api";
import { useLanguage } from "@/contexts/LanguageContext";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Send,
} from "lucide-react";

interface MemberOption {
  id: string;
  name: string;
  nickname?: string;
}

interface ChannelStatus {
  linked: boolean;
  enabled: boolean;
  lastError: string | null;
}

interface NotifyStatus {
  events: { debt: boolean; match: boolean };
  channels: { telegram: ChannelStatus };
}

interface MemberNotifyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groupId: string;
}

const POLL_INTERVAL_MS = 2500;

function formatRemaining(ms: number) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function MemberNotifyDialog({
  open,
  onOpenChange,
  groupId,
}: MemberNotifyDialogProps) {
  const { t } = useLanguage();
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState("");
  const [status, setStatus] = useState<NotifyStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [creatingLink, setCreatingLink] = useState(false);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [justLinked, setJustLinked] = useState(false);

  const resetLinkState = () => {
    setLinkUrl(null);
    setExpiresAt(null);
    setError(null);
    setCopied(false);
    setJustLinked(false);
  };

  useEffect(() => {
    if (!open || !groupId) return;
    let cancelled = false;
    setLoadingMembers(true);
    getDocs(query(collection(db, "members"), where("groupId", "==", groupId)))
      .then((snap) => {
        if (cancelled) return;
        const list = snap.docs
          .filter((d) => {
            const data = d.data();
            return !data.inactive && !data.isOpponent;
          })
          .map((d) => ({
            id: d.id,
            name: String(d.data().name || ""),
            nickname: d.data().nickname ? String(d.data().nickname) : undefined,
          }))
          .sort((a, b) => a.name.localeCompare(b.name, "vi"));
        setMembers(list);
      })
      .catch((err) => {
        console.error("Failed to load members for notify dialog:", err);
      })
      .finally(() => {
        if (!cancelled) setLoadingMembers(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, groupId]);

  const fetchStatus = useCallback(
    async (memberId: string): Promise<NotifyStatus | null> => {
      const res = await fetch(
        `${getApiBaseUrl()}/public/${encodeURIComponent(groupId)}/notifications/${encodeURIComponent(memberId)}`
      );
      if (!res.ok) return null;
      return (await res.json()) as NotifyStatus;
    },
    [groupId]
  );

  useEffect(() => {
    if (!open || !selectedMemberId) {
      setStatus(null);
      resetLinkState();
      return;
    }
    let cancelled = false;
    resetLinkState();
    setLoadingStatus(true);
    fetchStatus(selectedMemberId)
      .then((data) => {
        if (!cancelled) setStatus(data);
      })
      .catch(() => {
        if (!cancelled) setStatus(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingStatus(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedMemberId, fetchStatus]);

  const isExpired = expiresAt !== null && nowMs >= expiresAt;
  const telegramStatus = status?.channels?.telegram;

  // Poll status while waiting for the user to tap Start in Telegram.
  useEffect(() => {
    if (!open || !selectedMemberId || !linkUrl || !expiresAt || telegramStatus?.linked) {
      return;
    }
    if (Date.now() >= expiresAt) return;

    const timer = window.setInterval(() => {
      setNowMs(Date.now());
      if (Date.now() >= expiresAt) return;
      fetchStatus(selectedMemberId)
        .then((next) => {
          if (next?.channels?.telegram?.linked) {
            setStatus(next);
            setLinkUrl(null);
            setExpiresAt(null);
            setJustLinked(true);
          }
        })
        .catch(() => {
          // Silent retry on next poll tick.
        });
    }, POLL_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [open, selectedMemberId, linkUrl, expiresAt, telegramStatus?.linked, fetchStatus]);

  const handleCreateLink = async () => {
    if (!selectedMemberId) return;
    setCreatingLink(true);
    setError(null);
    setJustLinked(false);
    try {
      const res = await fetch(
        `${getApiBaseUrl()}/public/${encodeURIComponent(groupId)}/notifications/link`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memberId: selectedMemberId, channel: "telegram" }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data?.error === "ALREADY_LINKED") {
        setError(t("portal.notifyAlreadyLinkedError"));
        const refreshed = await fetchStatus(selectedMemberId);
        if (refreshed) setStatus(refreshed);
        return;
      }
      if (!res.ok || !data?.url) {
        setError(t("portal.notifyLinkError"));
        return;
      }
      setLinkUrl(String(data.url));
      setExpiresAt(Number(data.expiresAt) || Date.now() + 600_000);
      setNowMs(Date.now());
    } catch {
      setError(t("portal.notifyLinkError"));
    } finally {
      setCreatingLink(false);
    }
  };

  const handleCopyLink = () => {
    if (!linkUrl) return;
    void navigator.clipboard.writeText(linkUrl);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bell className="h-5 w-5 text-sky-500" />
            {t("portal.notifyDialogTitle")}
          </DialogTitle>
          <DialogDescription>{t("portal.notifyDialogDesc")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-1">
          <div className="space-y-1.5">
            <label
              htmlFor="notify-member-select"
              className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
            >
              {t("portal.notifySelectMember")}
            </label>
            {loadingMembers ? (
              <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("portal.notifyLoadingMembers")}
              </div>
            ) : (
              <select
                id="notify-member-select"
                value={selectedMemberId}
                onChange={(e) => setSelectedMemberId(e.target.value)}
                className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm font-medium text-foreground shadow-sm focus:outline-none focus:ring-2 focus:ring-primary"
              >
                <option value="">{t("portal.selectMemberPlaceholder")}</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.nickname ? ` (${m.nickname})` : ""}
                  </option>
                ))}
              </select>
            )}
          </div>

          {selectedMemberId && loadingStatus && (
            <div className="flex items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t("portal.notifyCheckingStatus")}
            </div>
          )}

          {selectedMemberId && !loadingStatus && telegramStatus?.linked && (
            <div className="space-y-3">
              {telegramStatus.enabled ? (
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-800 dark:text-emerald-200">
                  <div className="flex items-center gap-2 font-semibold">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    {justLinked
                      ? t("portal.notifySuccessToast")
                      : t("portal.notifyLinkedTitle")}
                  </div>
                  <p className="mt-1 text-xs opacity-90">{t("portal.notifyLinkedDesc")}</p>
                </div>
              ) : (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-200">
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    {t("portal.notifyPausedTitle")}
                  </div>
                  <p className="mt-1 text-xs opacity-90">{t("portal.notifyPausedDesc")}</p>
                </div>
              )}
              <p className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
                {t("portal.notifyResetHint")}
              </p>
            </div>
          )}

          {selectedMemberId && !loadingStatus && !telegramStatus?.linked && (
            <div className="space-y-3">
              {!linkUrl || isExpired ? (
                <>
                  {isExpired && (
                    <p className="text-xs text-amber-600 dark:text-amber-400">
                      {t("portal.notifyExpiredHint")}
                    </p>
                  )}
                  <Button
                    onClick={handleCreateLink}
                    disabled={creatingLink}
                    className="w-full gap-2 bg-sky-600 text-white hover:bg-sky-700"
                  >
                    {creatingLink ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                    {t("portal.notifyConnectBtn")}
                  </Button>
                </>
              ) : (
                <div className="space-y-3 rounded-lg border border-sky-500/30 bg-sky-500/5 p-4">
                  <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-500" />
                      {t("portal.notifyWaitingHint")}
                    </span>
                    {expiresAt && (
                      <span className="shrink-0 font-mono tabular-nums">
                        {t("portal.notifyExpiresIn", {
                          time: formatRemaining(expiresAt - nowMs),
                        })}
                      </span>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      asChild
                      className="flex-1 gap-2 bg-sky-600 text-white hover:bg-sky-700"
                    >
                      <a href={linkUrl} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="h-4 w-4" />
                        {t("portal.notifyOpenTelegramBtn")}
                      </a>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={handleCopyLink}
                      aria-label={t("common.copy")}
                    >
                      {copied ? (
                        <Check className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}

          {error && (
            <p className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
