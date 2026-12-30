import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Copy,
  History,
  Loader2,
  Receipt,
  RefreshCw,
  ShieldCheck,
  UserCheck,
  Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { getApiBaseUrl } from "@/lib/api";
import { cn, formatMatchDateTime } from "@/lib/utils";
import { toast } from "@/hooks/use-toast";
import { useLanguage } from "@/contexts/LanguageContext";

export type PaymentHistoryMethod = "ONLINE" | "MANUAL" | "SYSTEM_AUTO";

export interface MemberPaymentHistoryProof {
  orderCode?: string | null;
  orderAmountVnd?: number | null;
  bundledCount?: number;
  reference?: string | null;
  transactionDateTime?: string | null;
  description?: string | null;
  note?: string | null;
  bankName?: string | null;
  maskedAccount?: string | null;
  frontedByName?: string | null;
  totalAmountVnd?: number | null;
  payoutSettled?: boolean;
  payoutTransferMemo?: string | null;
}

export interface MemberPaymentHistoryEvent {
  status: string;
  method: string;
  reason?: string | null;
  actorName?: string | null;
  timestamp?: string | null;
}

export interface MemberPaymentHistoryItem {
  id: string;
  source: "match" | "bill";
  title?: string | null;
  subtitle?: string | null;
  dateIso?: string | null;
  memberId: string;
  memberName: string;
  amountVnd: number;
  status: "PAID" | "COVERED";
  method: PaymentHistoryMethod;
  paidAt?: string | null;
  paidByName?: string | null;
  paidByAccountUid?: string | null;
  paidByMemberId?: string | null;
  isPaidOnBehalf?: boolean;
  paidReason?: string | null;
  proof: MemberPaymentHistoryProof;
  history: MemberPaymentHistoryEvent[];
}

export interface MemberPaymentHistorySummary {
  paidCount: number;
  paidTotalVnd: number;
}

interface MemberPaymentHistoryProps {
  groupId: string;
  memberIds: string[];
  showMemberName?: boolean;
  refreshKey?: number;
  onSummaryChange?: (summary: MemberPaymentHistorySummary, loaded: boolean) => void;
}

type MethodFilter = "ALL" | PaymentHistoryMethod;

const formatDateTime = (iso: string | null | undefined, locale: string): string => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

export function MemberPaymentHistory({
  groupId,
  memberIds,
  showMemberName = false,
  refreshKey = 0,
  onSummaryChange,
}: MemberPaymentHistoryProps) {
  const { t, intlLocale } = useLanguage();
  const [items, setItems] = useState<MemberPaymentHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<MethodFilter>("ALL");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const memberKey = useMemo(
    () => [...new Set(memberIds.filter(Boolean))].sort().join(","),
    [memberIds]
  );

  const fetchHistory = useCallback(async () => {
    if (!groupId || !memberKey) {
      setItems([]);
      setError(null);
      onSummaryChange?.({ paidCount: 0, paidTotalVnd: 0 }, false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const url = `${getApiBaseUrl()}/public/${encodeURIComponent(groupId)}/member-payment-history?memberIds=${encodeURIComponent(memberKey)}`;
      const res = await fetch(url);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "LOAD_FAILED");
      }
      const data = await res.json();
      const nextItems: MemberPaymentHistoryItem[] = Array.isArray(data?.items) ? data.items : [];
      const summary: MemberPaymentHistorySummary = {
        paidCount: Number(data?.summary?.paidCount) || nextItems.length,
        paidTotalVnd: Number(data?.summary?.paidTotalVnd) || nextItems.reduce((s, it) => s + (Number(it.amountVnd) || 0), 0),
      };
      setItems(nextItems);
      setExpandedId((prev) => (prev && nextItems.some((it) => it.id === prev) ? prev : null));
      onSummaryChange?.(summary, true);
    } catch {
      setError(t("payHistory.loadError"));
      onSummaryChange?.({ paidCount: 0, paidTotalVnd: 0 }, false);
    } finally {
      setLoading(false);
    }
  }, [groupId, memberKey, onSummaryChange, t]);

  useEffect(() => {
    void fetchHistory();
  }, [fetchHistory, refreshKey]);

  const counts = useMemo(() => {
    return items.reduce(
      (acc, it) => {
        acc[it.method] = (acc[it.method] || 0) + 1;
        return acc;
      },
      { ONLINE: 0, MANUAL: 0, SYSTEM_AUTO: 0 } as Record<PaymentHistoryMethod, number>
    );
  }, [items]);

  const filteredItems = useMemo(
    () => (filter === "ALL" ? items : items.filter((it) => it.method === filter)),
    [items, filter]
  );

  const copyValue = (text: string) => {
    void navigator.clipboard.writeText(text);
    toast({ title: t("payHistory.copied") });
  };

  const renderMethodBadge = (method: PaymentHistoryMethod) => {
    if (method === "ONLINE") {
      return (
        <Badge
          variant="outline"
          className="text-[10px] px-1.5 py-0 h-5 gap-1 bg-emerald-500/10 text-emerald-700 border-emerald-500/30 dark:text-emerald-300"
        >
          <ShieldCheck className="h-3 w-3" />
          {t("payHistory.methodOnline")}
        </Badge>
      );
    }
    if (method === "SYSTEM_AUTO") {
      return (
        <Badge
          variant="outline"
          className="text-[10px] px-1.5 py-0 h-5 gap-1 bg-sky-500/10 text-sky-700 border-sky-500/30 dark:text-sky-300"
        >
          <Zap className="h-3 w-3" />
          {t("payHistory.methodAuto")}
        </Badge>
      );
    }
    return (
      <Badge
        variant="outline"
        className="text-[10px] px-1.5 py-0 h-5 gap-1 bg-amber-500/10 text-amber-700 border-amber-500/30 dark:text-amber-300"
      >
        <UserCheck className="h-3 w-3" />
        {t("payHistory.methodManual")}
      </Badge>
    );
  };

  const getItemTitle = (item: MemberPaymentHistoryItem) => {
    if (item.source === "match") {
      if (item.title) return item.title;
      return item.dateIso ? formatMatchDateTime(item.dateIso) : t("payHistory.matchFallback");
    }
    return item.title || t("payHistory.billFallback");
  };

  if (loading && items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-10 text-muted-foreground gap-2">
        <Loader2 className="h-6 w-6 animate-spin" />
        <span className="text-xs">{t("payHistory.loading")}</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-center space-y-3">
        <p className="text-sm text-destructive">{error}</p>
        <Button size="sm" variant="outline" onClick={() => void fetchHistory()} className="gap-1.5">
          <RefreshCw className="h-3.5 w-3.5" />
          {t("payHistory.retry")}
        </Button>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="rounded-xl border border-dashed bg-muted/20 p-8 text-center space-y-2">
        <Receipt className="h-7 w-7 mx-auto text-muted-foreground/70" />
        <p className="text-sm font-medium text-foreground">{t("payHistory.emptyTitle")}</p>
        <p className="text-xs text-muted-foreground">{t("payHistory.emptyDesc")}</p>
      </div>
    );
  }

  const filterOptions: Array<{ key: MethodFilter; label: string; count: number }> = [
    { key: "ALL", label: t("payHistory.filterAll"), count: items.length },
    { key: "ONLINE", label: t("payHistory.methodOnline"), count: counts.ONLINE },
    { key: "MANUAL", label: t("payHistory.methodManual"), count: counts.MANUAL },
    { key: "SYSTEM_AUTO", label: t("payHistory.methodAuto"), count: counts.SYSTEM_AUTO },
  ];

  return (
    <div className="space-y-3">
      {/* Filter chips + refresh */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {filterOptions.map((opt) => {
            if (opt.key !== "ALL" && opt.count === 0) return null;
            const active = filter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setFilter(opt.key)}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                  active
                    ? "border-primary bg-primary/15 text-foreground"
                    : "border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                {opt.label} <span className="opacity-70">({opt.count})</span>
              </button>
            );
          })}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0 text-muted-foreground hover:text-foreground"
          title={t("payHistory.refresh")}
          onClick={() => void fetchHistory()}
          disabled={loading}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
        </Button>
      </div>

      {/* History list */}
      <div className="space-y-2.5">
        {filteredItems.map((item) => {
          const isOpen = expandedId === item.id;
          const { proof } = item;
          const isBundled = Boolean(
            (proof.bundledCount && proof.bundledCount > 1) ||
            (proof.orderAmountVnd && proof.orderAmountVnd > item.amountVnd)
          );

          return (
            <div
              key={item.id}
              className="rounded-xl border border-border bg-card/80 overflow-hidden transition-colors hover:border-primary/40"
            >
              <button
                type="button"
                onClick={() => setExpandedId(isOpen ? null : item.id)}
                className="w-full text-left p-3 sm:p-3.5 flex items-start justify-between gap-3"
                aria-expanded={isOpen}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-sm text-foreground truncate">
                      {getItemTitle(item)}
                    </span>
                    {showMemberName && item.memberName && (
                      <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4 font-medium">
                        {item.memberName}
                      </Badge>
                    )}
                    {item.isPaidOnBehalf && (
                      <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4 font-medium text-emerald-700 border-emerald-200 dark:text-emerald-300 dark:border-emerald-800">
                        Được {item.paidByName || "người khác"} trả hộ
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                    {renderMethodBadge(item.method)}
                    <span>{formatDateTime(item.paidAt || item.dateIso, intlLocale)}</span>
                    {item.paidByName && (
                      <span className="truncate max-w-[160px]">· {item.paidByName}</span>
                    )}
                  </div>
                  {item.paidReason && !isOpen && (
                    <p className="text-[11px] text-muted-foreground/90 italic truncate">
                      {item.paidReason}
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <div className="text-right tabular-nums">
                    <p className="font-bold text-sm text-emerald-600 dark:text-emerald-400">
                      +{item.amountVnd.toLocaleString(intlLocale)}đ
                    </p>
                    <p className="text-[10px] text-muted-foreground flex items-center justify-end gap-0.5">
                      {t("payHistory.proofLabel")}
                      {isOpen ? (
                        <ChevronUp className="h-3 w-3" />
                      ) : (
                        <ChevronDown className="h-3 w-3" />
                      )}
                    </p>
                  </div>
                </div>
              </button>

              {isOpen && (
                <div className="border-t border-border/80 bg-muted/30 px-3 sm:px-3.5 py-3 space-y-3 text-xs">
                  {/* Evidence key-value box */}
                  <div className="rounded-lg border border-dashed border-border bg-background/60 p-2.5 space-y-1.5">
                    <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                      <Receipt className="h-3 w-3" />
                      {t("payHistory.evidenceHeading")}
                    </p>

                    <div className="flex justify-between gap-3">
                      <span className="text-muted-foreground">{t("payHistory.statusLabel")}</span>
                      <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                        {item.status === "COVERED" ? t("payHistory.statusCovered") : t("payHistory.statusPaid")}
                      </span>
                    </div>

                    <div className="flex justify-between gap-3">
                      <span className="text-muted-foreground">{t("payHistory.paidAtLabel")}</span>
                      <span className="font-mono text-right text-foreground">
                        {formatDateTime(item.paidAt, intlLocale)}
                      </span>
                    </div>

                    {item.paidByName && (
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">{t("payHistory.confirmedByLabel")}</span>
                        <span className="text-right font-medium text-foreground">{item.paidByName}</span>
                      </div>
                    )}

                    {proof.orderCode && (
                      <div className="flex justify-between items-center gap-3">
                        <span className="text-muted-foreground">{t("payHistory.orderCodeLabel")}</span>
                        <span className="flex items-center gap-1 font-mono font-semibold text-foreground">
                          #{proof.orderCode}
                          <button
                            type="button"
                            onClick={() => copyValue(proof.orderCode!)}
                            className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                            title={t("payHistory.copy")}
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        </span>
                      </div>
                    )}

                    {isBundled && proof.orderAmountVnd && (
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">{t("payHistory.bundledTotalLabel")}</span>
                        <span className="font-mono text-right text-foreground">
                          {proof.orderAmountVnd.toLocaleString(intlLocale)}đ
                          {proof.bundledCount && proof.bundledCount > 1
                            ? ` (${proof.bundledCount}x)`
                            : ""}
                        </span>
                      </div>
                    )}

                    {proof.reference && (
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">{t("payHistory.bankRefLabel")}</span>
                        <span className="font-mono text-right text-foreground">{proof.reference}</span>
                      </div>
                    )}

                    {proof.transactionDateTime && (
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">{t("payHistory.bankTimeLabel")}</span>
                        <span className="font-mono text-right text-foreground">{proof.transactionDateTime}</span>
                      </div>
                    )}

                    {(proof.bankName || proof.maskedAccount) && (
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">{t("payHistory.accountLabel")}</span>
                        <span className="font-mono text-right text-foreground">
                          {[proof.bankName, proof.maskedAccount].filter(Boolean).join(" · ")}
                        </span>
                      </div>
                    )}

                    {(proof.description || item.paidReason || proof.note) && (
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground shrink-0">{t("payHistory.noteLabel")}</span>
                        <span className="text-right text-foreground break-words">
                          {item.paidReason || proof.note || proof.description}
                        </span>
                      </div>
                    )}

                    {proof.totalAmountVnd && proof.totalAmountVnd > 0 && (
                      <div className="flex justify-between gap-3 pt-1 border-t border-border/60">
                        <span className="text-muted-foreground">
                          {item.source === "match" ? t("payHistory.matchTotalLabel") : t("payHistory.billTotalLabel")}
                        </span>
                        <span className="font-mono text-right text-foreground">
                          {proof.totalAmountVnd.toLocaleString(intlLocale)}đ
                        </span>
                      </div>
                    )}

                    {proof.frontedByName && (
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">{t("payHistory.frontedByLabel")}</span>
                        <span className="text-right text-foreground">{proof.frontedByName}</span>
                      </div>
                    )}

                    {proof.payoutSettled && proof.payoutTransferMemo && (
                      <div className="flex justify-between gap-3">
                        <span className="text-muted-foreground">{t("payHistory.refundMemoLabel")}</span>
                        <span className="font-mono text-right text-foreground">{proof.payoutTransferMemo}</span>
                      </div>
                    )}
                  </div>

                  {/* Audit timeline */}
                  {item.history.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1">
                        <History className="h-3 w-3" />
                        {t("payHistory.timelineHeading")}
                      </p>
                      <ol className="border-l-2 border-border ml-1.5 pl-3 space-y-1.5">
                        {item.history.map((ev, idx) => (
                          <li key={`${ev.timestamp || idx}-${idx}`} className="text-[11px] space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-foreground">{ev.status}</span>
                              <span className="text-muted-foreground">· {ev.method}</span>
                              {ev.actorName && (
                                <span className="text-muted-foreground">· {ev.actorName}</span>
                              )}
                            </div>
                            <p className="text-[10px] text-muted-foreground">
                              {formatDateTime(ev.timestamp, intlLocale)}
                              {ev.reason ? ` — ${ev.reason}` : ""}
                            </p>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
