import { useCallback, useEffect, useMemo, useState } from "react";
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
  Search,
  Send,
} from "lucide-react";

interface MemberOption {
  id: string;
  name: string;
  nickname?: string;
}

interface MemberNotifySummaryItem {
  memberId: string;
  linked: boolean;
  enabled: boolean;
}

interface MemberNotifyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groupId: string;
}

const POLL_INTERVAL_MS = 2500;
const MAX_MEMBERS_PER_LINK = 20;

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
  const [statusMap, setStatusMap] = useState<Map<string, MemberNotifySummaryItem>>(new Map());
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [creatingLink, setCreatingLink] = useState(false);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const [pendingMemberIds, setPendingMemberIds] = useState<string[]>([]);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [linkedSuccessNames, setLinkedSuccessNames] = useState<string[]>([]);

  const resetLinkState = useCallback(() => {
    setLinkUrl(null);
    setPendingMemberIds([]);
    setExpiresAt(null);
    setError(null);
    setCopied(false);
  }, []);

  const fetchSummary = useCallback(async (): Promise<Map<string, MemberNotifySummaryItem> | null> => {
    const res = await fetch(
      `${getApiBaseUrl()}/public/${encodeURIComponent(groupId)}/notifications-summary`
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    const next = new Map<string, MemberNotifySummaryItem>();
    for (const item of (data?.items || []) as MemberNotifySummaryItem[]) {
      if (item?.memberId) {
        next.set(item.memberId, {
          memberId: item.memberId,
          linked: Boolean(item.linked),
          enabled: Boolean(item.enabled),
        });
      }
    }
    return next;
  }, [groupId]);

  useEffect(() => {
    if (!open || !groupId) return;
    let cancelled = false;
    setSearchTerm("");
    setSelectedIds([]);
    setLinkedSuccessNames([]);
    resetLinkState();
    setLoadingMembers(true);
    setLoadingStatus(true);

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

    fetchSummary()
      .then((map) => {
        if (!cancelled && map) setStatusMap(map);
      })
      .catch(() => {
        // Non-fatal: checklist remains usable.
      })
      .finally(() => {
        if (!cancelled) setLoadingStatus(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, groupId, fetchSummary, resetLinkState]);

  const memberById = useMemo(() => {
    const map = new Map<string, MemberOption>();
    for (const m of members) map.set(m.id, m);
    return map;
  }, [members]);

  const filteredMembers = useMemo(() => {
    const needle = searchTerm.trim().toLowerCase();
    if (!needle) return members;
    return members.filter(
      (m) =>
        m.name.toLowerCase().includes(needle) ||
        (m.nickname && m.nickname.toLowerCase().includes(needle))
    );
  }, [members, searchTerm]);

  const isExpired = expiresAt !== null && nowMs >= expiresAt;
  const linkedPendingCount = useMemo(
    () => pendingMemberIds.filter((id) => statusMap.get(id)?.linked).length,
    [pendingMemberIds, statusMap]
  );

  // Poll summary while waiting for the user to tap Start in Telegram.
  useEffect(() => {
    if (!open || !linkUrl || !expiresAt || pendingMemberIds.length === 0) return;
    if (Date.now() >= expiresAt) return;

    const timer = window.setInterval(() => {
      setNowMs(Date.now());
      if (Date.now() >= expiresAt) return;
      fetchSummary()
        .then((next) => {
          if (!next) return;
          setStatusMap(next);
          const allLinked = pendingMemberIds.every((id) => next.get(id)?.linked);
          if (allLinked) {
            const names = pendingMemberIds.map((id) => memberById.get(id)?.name || id);
            setLinkedSuccessNames(names);
            setSelectedIds([]);
            setLinkUrl(null);
            setPendingMemberIds([]);
            setExpiresAt(null);
          }
        })
        .catch(() => {
          // Silent retry on next poll tick.
        });
    }, POLL_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [open, linkUrl, expiresAt, pendingMemberIds, fetchSummary, memberById]);

  const toggleMember = (memberId: string) => {
    if (statusMap.get(memberId)?.linked) return;
    setError(null);
    setLinkedSuccessNames([]);
    setSelectedIds((prev) => {
      if (prev.includes(memberId)) return prev.filter((id) => id !== memberId);
      if (prev.length >= MAX_MEMBERS_PER_LINK) {
        setError(t("portal.notifyMaxMembersError", { max: MAX_MEMBERS_PER_LINK }));
        return prev;
      }
      return [...prev, memberId];
    });
  };

  const handleCreateLink = async () => {
    if (selectedIds.length === 0) return;
    setCreatingLink(true);
    setError(null);
    setLinkedSuccessNames([]);
    try {
      const res = await fetch(
        `${getApiBaseUrl()}/public/${encodeURIComponent(groupId)}/notifications/link`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memberIds: selectedIds, channel: "telegram" }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data?.error === "ALREADY_LINKED") {
        const conflictIds: string[] = Array.isArray(data.alreadyLinkedMemberIds)
          ? data.alreadyLinkedMemberIds
          : [];
        const conflictNames = conflictIds
          .map((id) => memberById.get(id)?.name || id)
          .join(", ");
        setError(
          conflictNames
            ? `${t("portal.notifyAlreadyLinkedError")} (${conflictNames})`
            : t("portal.notifyAlreadyLinkedError")
        );
        const refreshed = await fetchSummary();
        if (refreshed) {
          setStatusMap(refreshed);
          setSelectedIds((prev) => prev.filter((id) => !refreshed.get(id)?.linked));
        }
        return;
      }
      if (!res.ok || !data?.url) {
        setError(t("portal.notifyLinkError"));
        return;
      }
      setLinkUrl(String(data.url));
      setPendingMemberIds(
        Array.isArray(data.memberIds) && data.memberIds.length > 0 ? data.memberIds : selectedIds
      );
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

  const waiting = Boolean(linkUrl) && !isExpired && pendingMemberIds.length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bell className="h-5 w-5 text-sky-500" />
            {t("portal.notifyDialogTitle")}
          </DialogTitle>
          <DialogDescription>{t("portal.notifyDialogMultiDesc")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 pt-1">
          {linkedSuccessNames.length > 0 && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-sm text-emerald-800 dark:text-emerald-200">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                {t("portal.notifySuccessMultiToast", { count: linkedSuccessNames.length })}
              </div>
              <p className="mt-1 text-xs opacity-90">{linkedSuccessNames.join(", ")}</p>
            </div>
          )}

          {!waiting && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {t("portal.notifySelectMembers")}
                </span>
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
                  >
                    {t("portal.notifyClearSelection", { count: selectedIds.length })}
                  </button>
                )}
              </div>

              {members.length > 6 && (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder={t("portal.notifySearchMembers")}
                    className="w-full rounded-lg border border-input bg-background py-2 pl-8 pr-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
              )}

              {loadingMembers || loadingStatus ? (
                <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t("portal.notifyLoadingMembers")}
                </div>
              ) : (
                <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-input bg-background p-1.5">
                  {filteredMembers.map((m) => {
                    const info = statusMap.get(m.id);
                    const isLinked = Boolean(info?.linked);
                    const isPaused = isLinked && !info?.enabled;
                    const checked = selectedIds.includes(m.id);
                    return (
                      <label
                        key={m.id}
                        className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors ${
                          isLinked
                            ? "cursor-not-allowed opacity-65"
                            : checked
                              ? "cursor-pointer bg-sky-500/10 text-foreground"
                              : "cursor-pointer hover:bg-muted/60"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={isLinked}
                          onChange={() => toggleMember(m.id)}
                          className="h-4 w-4 rounded border-input accent-sky-600"
                        />
                        <span className="min-w-0 flex-1 truncate font-medium">
                          {m.name}
                          {m.nickname ? (
                            <span className="font-normal text-muted-foreground">
                              {" "}
                              ({m.nickname})
                            </span>
                          ) : null}
                        </span>
                        {isLinked && !isPaused && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="h-3 w-3" />
                            {t("portal.notifyBadgeLinked")}
                          </span>
                        )}
                        {isPaused && (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            <AlertTriangle className="h-3 w-3" />
                            {t("portal.notifyBadgePaused")}
                          </span>
                        )}
                      </label>
                    );
                  })}
                  {filteredMembers.length === 0 && (
                    <p className="py-4 text-center text-xs text-muted-foreground">
                      {t("portal.notifyNoMemberMatch")}
                    </p>
                  )}
                </div>
              )}

              {isExpired && (
                <p className="text-xs text-amber-600 dark:text-amber-400">
                  {t("portal.notifyExpiredHint")}
                </p>
              )}

              <Button
                onClick={handleCreateLink}
                disabled={creatingLink || selectedIds.length === 0}
                className="w-full gap-2 bg-sky-600 text-white hover:bg-sky-700"
              >
                {creatingLink ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                {selectedIds.length > 0
                  ? t("portal.notifyConnectMultiBtn", { count: selectedIds.length })
                  : t("portal.notifyConnectBtn")}
              </Button>
            </div>
          )}

          {waiting && linkUrl && (
            <div className="space-y-3 rounded-lg border border-sky-500/30 bg-sky-500/5 p-4">
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-500" />
                  {t("portal.notifyWaitingMultiHint", {
                    done: linkedPendingCount,
                    total: pendingMemberIds.length,
                  })}
                </span>
                {expiresAt && (
                  <span className="shrink-0 font-mono tabular-nums">
                    {t("portal.notifyExpiresIn", {
                      time: formatRemaining(expiresAt - nowMs),
                    })}
                  </span>
                )}
              </div>
              <p className="text-xs text-foreground/85">
                {pendingMemberIds.map((id) => memberById.get(id)?.name || id).join(", ")}
              </p>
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
              <button
                type="button"
                onClick={resetLinkState}
                className="w-full text-center text-xs text-muted-foreground hover:underline"
              >
                {t("common.cancel")}
              </button>
            </div>
          )}

          <div className="space-y-2 rounded-lg border border-border/80 bg-muted/30 p-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t("portal.notifyScheduleTitle")}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border/70 text-muted-foreground">
                    <th className="py-1.5 pr-2 font-medium">{t("portal.notifyColEvent")}</th>
                    <th className="py-1.5 pr-2 font-medium">{t("portal.notifyColWhen")}</th>
                    <th className="py-1.5 font-medium">{t("portal.notifyColWho")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50 text-foreground/90">
                  <tr>
                    <td className="py-1.5 pr-2 font-medium whitespace-nowrap">
                      {t("portal.notifyEvtOpen")}
                    </td>
                    <td className="py-1.5 pr-2">{t("portal.notifyWhenOpen")}</td>
                    <td className="py-1.5">{t("portal.notifyWhoAll")}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 font-medium whitespace-nowrap">
                      {t("portal.notifyEvtUpdate")}
                    </td>
                    <td className="py-1.5 pr-2">{t("portal.notifyWhenUpdate")}</td>
                    <td className="py-1.5">{t("portal.notifyWhoAll")}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 font-medium whitespace-nowrap">
                      {t("portal.notifyEvtRemind")}
                    </td>
                    <td className="py-1.5 pr-2">{t("portal.notifyWhenRemind")}</td>
                    <td className="py-1.5">{t("portal.notifyWhoUnresponded")}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 font-medium whitespace-nowrap">
                      {t("portal.notifyEvtClose")}
                    </td>
                    <td className="py-1.5 pr-2">{t("portal.notifyWhenClose")}</td>
                    <td className="py-1.5">{t("portal.notifyWhoClose")}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 font-medium whitespace-nowrap">
                      {t("portal.notifyEvtAdminAtt")}
                    </td>
                    <td className="py-1.5 pr-2">{t("portal.notifyWhenAdminAtt")}</td>
                    <td className="py-1.5">{t("portal.notifyWhoAffected")}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 font-medium whitespace-nowrap">
                      {t("portal.notifyEvtCancel")}
                    </td>
                    <td className="py-1.5 pr-2">{t("portal.notifyWhenCancel")}</td>
                    <td className="py-1.5">{t("portal.notifyWhoAll")}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 font-medium whitespace-nowrap">
                      {t("portal.notifyEvtBill")}
                    </td>
                    <td className="py-1.5 pr-2">{t("portal.notifyWhenBill")}</td>
                    <td className="py-1.5">{t("portal.notifyWhoOwes")}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 font-medium whitespace-nowrap">
                      {t("portal.notifyEvtBillUpdate")}
                    </td>
                    <td className="py-1.5 pr-2">{t("portal.notifyWhenBillUpdate")}</td>
                    <td className="py-1.5">{t("portal.notifyWhoAffected")}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 font-medium whitespace-nowrap">
                      {t("portal.notifyEvtPayUpdate")}
                    </td>
                    <td className="py-1.5 pr-2">{t("portal.notifyWhenPayUpdate")}</td>
                    <td className="py-1.5">{t("portal.notifyWhoAffected")}</td>
                  </tr>
                  <tr>
                    <td className="py-1.5 pr-2 font-medium whitespace-nowrap">
                      {t("portal.notifyEvtDebt")}
                    </td>
                    <td className="py-1.5 pr-2">{t("portal.notifyWhenDebt")}</td>
                    <td className="py-1.5">{t("portal.notifyWhoOwes")}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <p className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
            {t("portal.notifyCommandsHint")}
          </p>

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
