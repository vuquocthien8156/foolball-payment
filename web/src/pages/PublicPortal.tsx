import { groupIdOf, scopedKey, groupKindOf } from "@/lib/groups";
import { hasFeature } from "@/lib/features";
import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { useGroupLinkedMember } from "@/hooks/useGroupLinkedMember";
import { PublicPageShell } from "@/components/PublicPageShell";
import { SportHeroBanner } from "@/components/SportHeroBanner";
import { getApiBaseUrl, postApiJson } from "@/lib/api";
import { PayOSCheckoutDialog } from "@/components/PayOSCheckoutDialog";
import { MemberNotifyDialog } from "@/components/MemberNotifyDialog";
import { PWAInstallPrompt } from "@/components/PWAInstallPrompt";
import { EloLeaderboardCard } from "@/components/elo/EloLeaderboardCard";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { FireConfetti } from "@/components/FireConfetti";
import {
  MemberPaymentHistory,
  MemberPaymentHistorySummary,
} from "@/components/MemberPaymentHistory";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  CalendarCheck,
  CreditCard,
  Loader2,
  Trophy,
  TrendingUp,
  Check,
  CheckSquare,
  Square,
  Copy,
  QrCode,
  ArrowRight,
  ExternalLink,
  Bell,
} from "lucide-react";
import { Link } from "react-router-dom";
import { useCallback, useEffect, useState, useMemo } from "react";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  where,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { ensureNotificationToken } from "@/lib/notifications";
import { formatMatchDateTime } from "@/lib/utils";
import { useLanguage } from "@/contexts/LanguageContext";

interface TopHighlight {
  mvpName: string;
  mvpVotes: number;
  topScorerNames: string[];
  topScorerFinal: number;
  topScorerPeer: number;
  topScorerAdmin: number;
  hasAdminScore: boolean;
  matchDateLabel: string;
}

const MIN_MVP_VOTES = 2;

const SharedBillsPublicPortal = ({
  groupId,
  group,
}: {
  groupId: string;
  group: any;
}) => {
  const { t, intlLocale } = useLanguage();
  const [data, setData] = useState<{
    bills: any[];
    payout: any;
    members?: Array<{ id: string; name: string }>;
    inactiveMemberIds?: string[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [copiedAcc, setCopiedAcc] = useState(false);
  const [copiedAmount, setCopiedAmount] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState<string>("");
  const [activePayTab, setActivePayTab] = useState<"unpaid" | "history">("unpaid");
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  const [historySummary, setHistorySummary] = useState<MemberPaymentHistorySummary>({
    paidCount: 0,
    paidTotalVnd: 0,
  });
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const handleHistorySummary = useCallback(
    (summary: MemberPaymentHistorySummary, loaded: boolean) => {
      setHistorySummary(summary);
      setHistoryLoaded(loaded);
    },
    []
  );
  const selectedMemberIds = useMemo(
    () => (selectedMemberId ? [selectedMemberId] : []),
    [selectedMemberId]
  );
  const [selectedAllocationKeys, setSelectedAllocationKeys] = useState<Set<string>>(new Set());
  const [isPayingPayOS, setIsPayingPayOS] = useState(false);
  const [checkoutModal, setCheckoutModal] = useState<{
    open: boolean;
    checkoutUrl: string;
    orderCode?: number | string;
    amount?: number;
    returnUrl?: string;
  }>({ open: false, checkoutUrl: "" });

  const sharedBillsCacheKey = `bun_pay_shared_bills_v1:${groupId}`;

  const loadData = () => {
    fetch(`${getApiBaseUrl()}/public/${groupId}/shared-bills`)
      .then((res) => res.json())
      .then((res) => {
        setData(res);
        try {
          localStorage.setItem(sharedBillsCacheKey, JSON.stringify(res));
        } catch {}
      })
      .catch((e) => console.error(e))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    try {
      const cached = localStorage.getItem(sharedBillsCacheKey);
      if (cached) {
        setData(JSON.parse(cached));
        setLoading(false);
      }
    } catch {}
    loadData();
  }, [groupId]);

  const bills = data?.bills || [];
  const payout = data?.payout;

  // Extract active selectable members, excluding any marked inactive.
  const allMembers = useMemo(() => {
    const inactiveSet = new Set(data?.inactiveMemberIds || []);
    const map = new Map<string, string>();
    for (const m of data?.members || []) {
      if (m.id && m.name && !inactiveSet.has(m.id)) map.set(m.id, m.name);
    }
    for (const b of bills) {
      for (const a of b.allocations || []) {
        if (a.memberId && a.name && !inactiveSet.has(a.memberId)) {
          map.set(a.memberId, a.name);
        }
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [bills, data?.members, data?.inactiveMemberIds]);

  useEffect(() => {
    if (!selectedMemberId || !data) return;
    if (!allMembers.some((m) => m.id === selectedMemberId)) {
      setSelectedMemberId("");
      setSelectedAllocationKeys(new Set());
    }
  }, [allMembers, data, selectedMemberId]);

  // Find all unpaid allocations across all open bills for the selected member
  const memberUnpaidAllocations = useMemo(() => {
    if (!selectedMemberId) return [];
    const list: Array<{
      key: string;
      billId: string;
      billTitle: string;
      billingDate: string;
      allocationId: string;
      amountVnd: number;
    }> = [];
    for (const b of bills) {
      for (const a of b.allocations || []) {
        if (a.memberId === selectedMemberId && a.state === "unpaid") {
          list.push({
            key: `${b.id}__${a.id}`,
            billId: b.id,
            billTitle: b.title,
            billingDate: b.billingDate || b.dueDate || "",
            allocationId: a.id,
            amountVnd: a.amountVnd,
          });
        }
      }
    }
    return list;
  }, [bills, selectedMemberId]);

  // When selected member changes, default to selecting all their unpaid allocations
  useEffect(() => {
    if (selectedMemberId && memberUnpaidAllocations.length > 0) {
      setSelectedAllocationKeys(new Set(memberUnpaidAllocations.map((it) => it.key)));
    } else {
      setSelectedAllocationKeys(new Set());
    }
  }, [selectedMemberId, memberUnpaidAllocations]);

  const toggleAllocation = (key: string) => {
    setSelectedAllocationKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedAllocationKeys.size === memberUnpaidAllocations.length) {
      setSelectedAllocationKeys(new Set());
    } else {
      setSelectedAllocationKeys(new Set(memberUnpaidAllocations.map((it) => it.key)));
    }
  };

  const selectedAllocations = useMemo(() => {
    return memberUnpaidAllocations.filter((it) => selectedAllocationKeys.has(it.key));
  }, [memberUnpaidAllocations, selectedAllocationKeys]);

  const totalSelected = useMemo(() => {
    return selectedAllocations.reduce((sum, it) => sum + it.amountVnd, 0);
  }, [selectedAllocations]);

  const selectedMemberName = useMemo(() => {
    return allMembers.find((m) => m.id === selectedMemberId)?.name || "";
  }, [allMembers, selectedMemberId]);

  const allUnpaidGroupAllocations = useMemo(() => {
    const list: Array<{ billId: string; allocationId: string; memberId: string; amountVnd: number }> = [];
    for (const b of bills) {
      for (const a of b.allocations || []) {
        if (a.state === "unpaid" && Number(a.amountVnd) > 0) {
          list.push({
            billId: b.id,
            allocationId: a.id,
            memberId: a.memberId,
            amountVnd: Math.round(Number(a.amountVnd) || 0),
          });
        }
      }
    }
    return list;
  }, [bills]);

  const allUnpaidGroupTotal = useMemo(
    () => allUnpaidGroupAllocations.reduce((sum, it) => sum + it.amountVnd, 0),
    [allUnpaidGroupAllocations]
  );

  const handlePayAllUnpaidOnBehalf = async () => {
    if (allUnpaidGroupAllocations.length === 0) return;
    setIsPayingPayOS(true);
    try {
      const resData = await postApiJson("/create-payment-link", {
        groupId,
        memberId: linkedMemberId || selectedMemberId || allUnpaidGroupAllocations[0].memberId,
        billAllocations: allUnpaidGroupAllocations.map((it) => ({
          billId: it.billId,
          allocationId: it.allocationId,
        })),
      });
      if (resData.checkoutUrl) {
        setCheckoutModal({
          open: true,
          checkoutUrl: resData.checkoutUrl,
          orderCode: resData.orderCode,
          amount: allUnpaidGroupTotal,
          returnUrl: resData.returnUrl,
        });
      }
    } catch (err) {
      toast({
        variant: "destructive",
        title: t("portal.createPayLinkFailed"),
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setIsPayingPayOS(false);
    }
  };

  useEffect(() => {
    if (linkedMemberId && !selectedMemberId) {
      setSelectedMemberId(linkedMemberId);
    }
  }, [linkedMemberId, selectedMemberId]);

  const handlePayOS = async () => {
    if (selectedAllocations.length === 0 || !selectedMemberId) return;
    setIsPayingPayOS(true);
    try {
      const resData = await postApiJson("/create-payment-link", {
        groupId,
        memberId: selectedMemberId,
        billAllocations: selectedAllocations.map((it) => ({
          billId: it.billId,
          allocationId: it.allocationId,
        })),
      });
      if (resData.checkoutUrl) {
        setCheckoutModal({
          open: true,
          checkoutUrl: resData.checkoutUrl,
          orderCode: resData.orderCode,
          amount: totalSelected,
          returnUrl: resData.returnUrl,
        });
      }
    } catch (err: any) {
      alert(err.message || t("portal.createPayError"));
    } finally {
      setIsPayingPayOS(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <p className="text-muted-foreground">{t("portal.sharedLoading")}</p>
      </div>
    );
  }

  const memoTransfer = `${selectedMemberName} ${selectedAllocations.map((a) => a.billTitle).join(" ")}`.slice(0, 40);

  const vietQrUrl = payout?.bankBin && payout?.accountNumber && totalSelected > 0
    ? `https://img.vietqr.io/image/${payout.bankBin}-${payout.accountNumber}-compact.png?amount=${totalSelected}&addInfo=${encodeURIComponent(memoTransfer)}&accountName=${encodeURIComponent(payout.accountHolder || "")}`
    : payout?.bankBin && payout?.accountNumber
      ? `https://img.vietqr.io/image/${payout.bankBin}-${payout.accountNumber}-compact.png?accountName=${encodeURIComponent(payout.accountHolder || "")}`
      : null;

  return (
    <PublicPageShell currentSubPath="public" maxWidth="5xl">
      <div className="space-y-6 sm:space-y-8">
        <SportHeroBanner
          group={group}
          title={group?.name || t("portal.sharedDefaultTitle")}
          subtitle={t("portal.sharedSubtitle")}
        />

        {/* PWA Install Banner */}
        <PWAInstallPrompt variant="banner" />

        {/* Member Debt Consolidation & Pay Box */}
        <Card className="border-primary/30 shadow-md bg-card overflow-hidden">
          <CardHeader className="bg-primary/5 pb-4 border-b">
            <CardTitle className="text-lg flex items-center gap-2">
              <CreditCard className="h-5 w-5 text-primary" />
              {t("portal.sharedPayBoxTitle")}
            </CardTitle>
            <CardDescription>
              {t("portal.sharedPayBoxDesc")}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-5 space-y-5">
            <div>
              <label htmlFor="member-select" className="text-xs font-semibold text-muted-foreground block mb-1.5 uppercase tracking-wider">
                {t("portal.selectYourName")}
              </label>
              <select
                id="member-select"
                value={selectedMemberId}
                onChange={(e) => setSelectedMemberId(e.target.value)}
                className="w-full rounded-lg border border-input bg-background text-foreground px-3 py-2.5 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-primary font-medium"
              >
                <option value="">{t("portal.selectMemberPlaceholder")}</option>
                {allMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>

            {selectedMemberId ? (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl border border-border bg-muted/40 p-3">
                    <p className="text-[11px] font-medium text-muted-foreground">
                      {t("payHistory.summaryUnpaid")}
                    </p>
                    <p className="text-base sm:text-lg font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                      {memberUnpaidAllocations.reduce((sum, a) => sum + a.amountVnd, 0).toLocaleString(intlLocale)}đ
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      {t("payHistory.itemsCount", { count: memberUnpaidAllocations.length })}
                    </p>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/40 p-3">
                    <p className="text-[11px] font-medium text-muted-foreground">
                      {t("payHistory.summaryPaid")}
                    </p>
                    <p className="text-base sm:text-lg font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                      {historyLoaded ? `${historySummary.paidTotalVnd.toLocaleString(intlLocale)}đ` : "—"}
                    </p>
                    {historyLoaded && (
                      <p className="text-[10px] text-muted-foreground">
                        {t("payHistory.itemsCount", { count: historySummary.paidCount })}
                      </p>
                    )}
                  </div>
                </div>

                <Tabs
                  value={activePayTab}
                  onValueChange={(v) => setActivePayTab(v === "history" ? "history" : "unpaid")}
                >
                  <TabsList className="grid w-full grid-cols-2">
                    <TabsTrigger value="unpaid" className="gap-1.5 text-xs sm:text-sm">
                      <span>{t("payHistory.tabUnpaid")}</span>
                      <span className="rounded-full bg-background/70 px-1.5 py-0 text-[10px] font-semibold tabular-nums">
                        {memberUnpaidAllocations.length}
                      </span>
                    </TabsTrigger>
                    <TabsTrigger value="history" className="gap-1.5 text-xs sm:text-sm">
                      <span>{t("payHistory.tabHistory")}</span>
                      {historyLoaded && (
                        <span className="rounded-full bg-background/70 px-1.5 py-0 text-[10px] font-semibold tabular-nums">
                          {historySummary.paidCount}
                        </span>
                      )}
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="unpaid" className="mt-4">
              {memberUnpaidAllocations.length === 0 ? (
                <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-4 text-emerald-800 dark:bg-emerald-500/10 dark:border-emerald-500/30 dark:text-emerald-300 text-sm flex flex-wrap items-center justify-between gap-3 animate-pop-in">
                  <div className="flex items-center gap-3">
                    <FireConfetti key={selectedMemberId} />
                    <Check className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <div>
                      <p className="font-semibold">{t("portal.noDebtsTitle", { name: selectedMemberName })}</p>
                      <p className="text-xs text-emerald-700 dark:text-emerald-300/90 mt-0.5">{t("portal.noDebtsDesc")}</p>
                    </div>
                  </div>
                  {historyLoaded && historySummary.paidCount > 0 && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setActivePayTab("history")}
                    >
                      {t("payHistory.viewHistoryBtn", { count: historySummary.paidCount })}
                    </Button>
                  )}
                </div>
              ) : (
                <div className="space-y-4 pt-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                      {t("portal.selectPeriods", { selected: selectedAllocationKeys.size, total: memberUnpaidAllocations.length })}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs font-medium"
                      onClick={toggleSelectAll}
                    >
                      {selectedAllocationKeys.size === memberUnpaidAllocations.length ? t("portal.unselectAll") : t("portal.selectAll")}
                    </Button>
                  </div>

                  {allUnpaidGroupAllocations.length > memberUnpaidAllocations.length && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50/60 dark:border-blue-900 dark:bg-blue-950/30 px-3 py-2 text-xs">
                      <span className="text-blue-800 dark:text-blue-200">
                        Cả nhóm còn <b>{allUnpaidGroupAllocations.length}</b> khoản chưa đóng ({allUnpaidGroupTotal.toLocaleString(intlLocale)} VND)
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={isPayingPayOS}
                        className="h-7 text-xs border-blue-300 text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:text-blue-200"
                        onClick={() => void handlePayAllUnpaidOnBehalf()}
                      >
                        Trả hộ tất cả
                      </Button>
                    </div>
                  )}

                  <div className="divide-y rounded-lg border bg-muted/40">
                    {memberUnpaidAllocations.map((alloc) => {
                      const isSelected = selectedAllocationKeys.has(alloc.key);
                      return (
                        <div
                          key={alloc.key}
                          onClick={() => toggleAllocation(alloc.key)}
                          className={`flex items-center justify-between p-3 cursor-pointer transition-colors ${
                            isSelected ? "bg-primary/5" : "hover:bg-card"
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            {isSelected ? (
                              <CheckSquare className="h-5 w-5 text-primary shrink-0" />
                            ) : (
                              <Square className="h-5 w-5 text-muted-foreground shrink-0" />
                            )}
                            <div>
                              <p className="font-medium text-sm text-foreground">{alloc.billTitle}</p>
                              {alloc.billingDate ? (
                                <p className="text-xs text-muted-foreground">{t("portal.periodLabel", { date: alloc.billingDate })}</p>
                              ) : null}
                            </div>
                          </div>
                          <span className="font-mono font-semibold text-sm">
                            {alloc.amountVnd.toLocaleString(intlLocale)} VND
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Payment Actions & Summary */}
                  {totalSelected > 0 ? (
                    <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 space-y-4">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-foreground">{t("portal.totalSelected", { count: selectedAllocations.length })}</span>
                        <span className="text-2xl font-black text-primary font-mono tabular-nums">
                          <AnimatedNumber
                            value={totalSelected}
                            format={(n) => `${Math.round(n).toLocaleString(intlLocale)} VND`}
                          />
                        </span>
                      </div>

                      <div className="flex flex-col sm:flex-row gap-3 pt-2">
                        <Button
                          size="lg"
                          onClick={handlePayOS}
                          disabled={isPayingPayOS}
                          className="flex-1 font-semibold flex items-center justify-center gap-2 shadow-sm"
                        >
                          {isPayingPayOS ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" />
                              {t("portal.redirectingPayOS")}
                            </>
                          ) : (
                            <>
                              <CreditCard className="h-4 w-4" />
                              {t("portal.payWithPayOS")}
                            </>
                          )}
                        </Button>
                      </div>

                      {vietQrUrl && payout?.accountNumber ? (
                        <div className="pt-3 border-t border-primary/10 space-y-3">
                          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider text-center">
                            {t("portal.orScanQr", { amount: totalSelected.toLocaleString(intlLocale) })}
                          </p>
                          <div className="flex flex-col sm:flex-row items-center justify-center gap-5">
                            <div className="qr-frame-glow rounded-xl border bg-white p-2 shadow-sm shrink-0">
                              <img
                                src={vietQrUrl}
                                alt={t("portal.qrAlt")}
                                className="w-48 h-auto rounded-lg"
                              />
                            </div>
                            <div className="space-y-2 text-xs sm:text-left text-center">
                              <p><span className="text-muted-foreground">{t("portal.bankLabel")}</span> <strong>{payout.bankName || payout.bankBin}</strong></p>
                              <p className="flex items-center justify-center sm:justify-start gap-1.5">
                                <span className="text-muted-foreground">{t("portal.accountNoLabel")}</span>
                                <strong className="font-mono text-sm">{payout.accountNumber}</strong>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 px-1.5 text-[11px]"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(payout.accountNumber);
                                    setCopiedAcc(true);
                                    setTimeout(() => setCopiedAcc(false), 2000);
                                  }}
                                >
                                  {copiedAcc ? t("portal.copiedAcc") : t("portal.copyAcc")}
                                </Button>
                              </p>
                              <p className="flex items-center justify-center sm:justify-start gap-1.5">
                                <span className="text-muted-foreground">{t("portal.amountLabel")}</span>
                                <strong className="font-mono text-sm text-primary">{totalSelected.toLocaleString(intlLocale)} VND</strong>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 px-1.5 text-[11px]"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(String(totalSelected));
                                    setCopiedAmount(true);
                                    setTimeout(() => setCopiedAmount(false), 2000);
                                  }}
                                >
                                  {copiedAmount ? t("portal.copiedAmount") : t("portal.copyAmount")}
                                </Button>
                              </p>
                              <p><span className="text-muted-foreground">{t("portal.accountHolderLabel")}</span> <strong>{payout.accountHolder || "—"}</strong></p>
                              <p className="text-[11px] text-muted-foreground">{t("portal.transferMemoLabel")} <strong className="text-foreground">{memoTransfer}</strong></p>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
                  </TabsContent>

                  <TabsContent
                    value="history"
                    forceMount
                    className="mt-4 data-[state=inactive]:hidden"
                  >
                    <MemberPaymentHistory
                      groupId={groupId}
                      memberIds={selectedMemberIds}
                      refreshKey={historyRefreshKey}
                      onSummaryChange={handleHistorySummary}
                    />
                  </TabsContent>
                </Tabs>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground italic text-center py-2">
                {t("portal.selectNameHint")}
              </p>
            )}
          </CardContent>
        </Card>

        {/* Group Open Bills Transparency List */}
        <div className="space-y-4">
          <h2 className="text-lg font-bold flex items-center justify-between">
            <span>{t("portal.openBillsTitle", { count: bills.length })}</span>
          </h2>
          {!bills.length ? (
            <Card className="p-8 text-center text-muted-foreground border-dashed">
              {t("portal.noOpenBills")}
            </Card>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              {bills.map((bill) => (
              <Card key={bill.id} className="shadow-sm">
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="text-lg">{bill.title}</CardTitle>
                      <CardDescription>
                        {bill.dueDate ? (
                          <>{t("portal.dueDateLabel")} <strong className="text-foreground">{bill.dueDate}</strong></>
                        ) : null}
                      </CardDescription>
                    </div>
                    <span className="rounded-full bg-primary/10 px-3 py-1 text-sm font-semibold text-primary">
                      {bill.amountVnd.toLocaleString(intlLocale)} VND
                    </span>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2">
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                      {t("portal.membersListLabel")}
                    </p>
                    <div className="divide-y rounded-lg border bg-card">
                      {(bill.allocations || []).map((a: any) => (
                        <div
                          key={a.id}
                          className="flex items-center justify-between p-3 text-sm"
                        >
                          <span className="font-medium">{a.name}</span>
                          <div className="flex items-center gap-3">
                            <span className="font-mono">
                              {a.amountVnd.toLocaleString(intlLocale)} VND
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-xs font-medium ${
                                a.state === "paid"
                                  ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                                  : a.state === "covered_by_payer"
                                    ? "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300"
                                    : "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
                              }`}
                            >
                              {a.state === "paid"
                                ? t("portal.statePaid")
                                : a.state === "covered_by_payer"
                                  ? t("portal.stateCovered")
                                  : t("portal.stateUnpaid")}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))
            }
            </div>
          )}
        </div>
      </div>

      <PayOSCheckoutDialog
        open={checkoutModal.open}
        onOpenChange={(open) => setCheckoutModal((prev) => ({ ...prev, open }))}
        checkoutUrl={checkoutModal.checkoutUrl}
        orderCode={checkoutModal.orderCode}
        amount={checkoutModal.amount}
        returnUrl={checkoutModal.returnUrl}
        onSuccess={() => {
          setSelectedAllocationKeys(new Set());
          setHistoryRefreshKey((k) => k + 1);
          loadData();
        }}
      />
    </PublicPageShell>
  );
};

const PublicPortal = () => {
  const { groupId, group } = useGroup();
  const { memberId: linkedMemberId } = useGroupLinkedMember(groupId);
  const groupPath = useGroupPath();
  const { t, lang } = useLanguage();
  if (groupKindOf(group) === "shared_bills") {
    return <SharedBillsPublicPortal groupId={groupId} group={group} />;
  }
  const [highlight, setHighlight] = useState<TopHighlight | null>(null);
  const SHOW_HIGHLIGHT = false;
  const SHOW_SCOREBOARD = false;

  const [isLoadingHighlight, setIsLoadingHighlight] = useState(false);
  const [scoreboard, setScoreboard] = useState<
    { teamId: string; teamName: string; wins: number }[]
  >([]);
  const [isLoadingScoreboard, setIsLoadingScoreboard] = useState(false);
  const [notifyDialogOpen, setNotifyDialogOpen] = useState(false);

  useEffect(() => {
    const requestNotify = async () => {
      if (typeof Notification === "undefined") return;
      const prompted = localStorage.getItem(
        scopedKey("publicNotifyPrompted", groupId),
      );
      if (prompted && Notification.permission === "denied") return;
      const token = await ensureNotificationToken(null, groupId);
      localStorage.setItem(scopedKey("publicNotifyPrompted", groupId), "1");
      if (token) {
        console.info("[notify] Token registered from /public");
      }
    };
    requestNotify();
  }, [groupId]);

  useEffect(() => {
    if (!SHOW_HIGHLIGHT || !hasFeature(groupId, group, "ratings")) {
      setIsLoadingHighlight(false);
      return;
    }
    const fetchHighlight = async () => {
      setIsLoadingHighlight(true);
      try {
        const matchesQuery = query(
          collection(db, "matches"),
          where("groupId", "==", groupId),
          where("status", "==", "PUBLISHED"),
          orderBy("date", "desc"),
          limit(3),
        );
        const matchesSnapshot = await getDocs(matchesQuery);

        let latest: TopHighlight | null = null;

        for (const matchDoc of matchesSnapshot.docs) {
          const matchData = matchDoc.data();
          if (matchData.isDeleted) continue;

          // Only show ratings if admin has published them
          if (!matchData.ratingsPublished) continue;

          const dateObj = matchData.date;
          const matchDate =
            dateObj?.toDate?.() || new Date(dateObj as unknown as string);

          const ratingsSnapshot = await getDocs(
            collection(matchDoc.ref, "ratings"),
          );
          const adminRatingsSnapshot = await getDocs(
            collection(matchDoc.ref, "adminRatings"),
          );
          if (ratingsSnapshot.empty && adminRatingsSnapshot.empty) continue;

          const playerRatings = new Map<
            string,
            { totalPoints: number; ratingCount: number }
          >();
          const mvpVotes = new Map<string, number>();
          const adminRatings = new Map<string, number>();

          ratingsSnapshot.forEach((ratingDoc) => {
            const rating = ratingDoc.data();
            rating.playerRatings.forEach(
              (playerRating: { memberId: string; score: number }) => {
                const current = playerRatings.get(playerRating.memberId) || {
                  totalPoints: 0,
                  ratingCount: 0,
                };
                current.totalPoints += playerRating.score;
                current.ratingCount += 1;
                playerRatings.set(playerRating.memberId, current);
              },
            );

            if (rating.mvpPlayerId) {
              if (rating.ratedByMemberId === rating.mvpPlayerId) {
                return;
              }
              mvpVotes.set(
                rating.mvpPlayerId,
                (mvpVotes.get(rating.mvpPlayerId) || 0) + 1,
              );
            }
          });

          adminRatingsSnapshot.forEach((docSnap) => {
            const data = docSnap.data();
            const raw = data.score;
            const score =
              typeof raw === "number" ? raw : Number.parseFloat(raw || "0");
            if (!Number.isFinite(score)) return;
            adminRatings.set(docSnap.id, score);
          });

          const combinedRatings = new Map<
            string,
            { peer: number; admin: number; final: number; hasAdmin: boolean }
          >();

          playerRatings.forEach((data, memberId) => {
            const peer =
              data.ratingCount > 0 ? data.totalPoints / data.ratingCount : 0;
            const admin = adminRatings.get(memberId) || 0;
            combinedRatings.set(memberId, {
              peer,
              admin,
              final: Math.min(peer + admin, 10),
              hasAdmin: adminRatings.has(memberId),
            });
          });

          adminRatings.forEach((admin, memberId) => {
            if (combinedRatings.has(memberId)) return;
            combinedRatings.set(memberId, {
              peer: 0,
              admin,
              final: Math.min(admin, 10),
              hasAdmin: true,
            });
          });

          const ratingEntries = Array.from(combinedRatings.entries()).sort(
            (a, b) => b[1].final - a[1].final,
          );
          const topRatingEntry = ratingEntries[0];
          const topRatingEntries =
            ratingEntries.length > 0
              ? ratingEntries.filter(
                  (entry) =>
                    Math.abs(entry[1].final - ratingEntries[0][1].final) < 1e-9,
                )
              : [];

          const topMvpEntry = Array.from(mvpVotes.entries())
            .filter(([, count]) => count >= MIN_MVP_VOTES)
            .sort((a, b) => b[1] - a[1])[0];

          // Chỉ fetch tên cho những người cần hiển thị
          const memberIds = Array.from(
            new Set(
              [
                ...topRatingEntries.map((entry) => entry[0]),
                topMvpEntry?.[0],
              ].filter(Boolean) as string[],
            ),
          );
          const nameCache = new Map<string, string>();
          await Promise.all(
            memberIds.map(async (id) => {
              const snap = await getDoc(doc(db, "members", id));
              if (snap.exists() && groupIdOf(snap.data()) === groupId) {
                nameCache.set(id, snap.data().name || "Không rõ");
              }
            }),
          );

          latest = {
            mvpName: topMvpEntry
              ? nameCache.get(topMvpEntry[0]) || "Không rõ"
              : "Chưa đủ 2 phiếu hợp lệ",
            mvpVotes: topMvpEntry?.[1] || 0,
            topScorerNames:
              topRatingEntries.length > 0
                ? topRatingEntries.map(
                    (entry) => nameCache.get(entry[0]) || "Không rõ",
                  )
                : [],
            topScorerFinal: topRatingEntry ? topRatingEntry[1].final : 0,
            topScorerPeer: topRatingEntry ? topRatingEntry[1].peer : 0,
            topScorerAdmin: topRatingEntry ? topRatingEntry[1].admin : 0,
            hasAdminScore: topRatingEntry ? topRatingEntry[1].hasAdmin : false,
            matchDateLabel: formatMatchDateTime(matchDate, lang),
          };
          break;
        }

        setHighlight(latest);
      } catch (error) {
        console.error("Error fetching highlight:", error);
        setHighlight(null);
      } finally {
        setIsLoadingHighlight(false);
      }
    };

    fetchHighlight();
  }, [groupId, group]);

  useEffect(() => {
    if (!SHOW_SCOREBOARD || !hasFeature(groupId, group, "scoring")) {
      setIsLoadingScoreboard(false);
      return;
    }
    const fetchScoreboard = async () => {
      setIsLoadingScoreboard(true);
      try {
        const matchesSnapshot = await getDocs(
          query(
            collection(db, "matches"),
            where("groupId", "==", groupId),
            orderBy("date", "desc"),
            limit(25),
          ),
        );

        const winsMap = new Map<
          string,
          { teamId: string; teamName: string; wins: number }
        >();

        for (const matchDoc of matchesSnapshot.docs) {
          const matchData = matchDoc.data();
          if (matchData.isDeleted) continue;
          if (matchData.status && matchData.status !== "PUBLISHED") {
            continue;
          }
          const sharesSnapshot = await getDocs(
            collection(matchDoc.ref, "shares"),
          );
          if (sharesSnapshot.empty) continue;

          const totals = new Map<string, { total: number; teamName: string }>();

          sharesSnapshot.forEach((shareDoc) => {
            const share = shareDoc.data();
            if (!share.teamId || typeof share.amount !== "number") return;
            const teamId = share.teamId;
            const teamName =
              matchData.teamNames?.[teamId] ||
              matchData.teamsConfig?.find((t: any) => t.id === teamId)?.name ||
              `Đội ${teamId}`;
            const entry = totals.get(teamId) || { total: 0, teamName };
            entry.total += share.amount;
            entry.teamName = teamName;
            totals.set(teamId, entry);
          });

          totals.forEach((info, teamId) => {
            const record = winsMap.get(teamId);
            if (!record) {
              winsMap.set(teamId, {
                teamId,
                teamName: info.teamName,
                wins: 0,
              });
            }
          });

          if (totals.size < 2) continue;
          const sortedTotals = Array.from(totals.entries()).sort(
            (a, b) => a[1].total - b[1].total,
          );
          // Only count a win if there's a single lowest-paying team (no tie at the bottom)
          if (sortedTotals[0][1].total === sortedTotals[1][1].total) continue;

          const [winningId, winningInfo] = sortedTotals[0];
          const current = winsMap.get(winningId);
          if (current) {
            current.wins += 1;
            if (!current.teamName || current.teamName.startsWith("Đội")) {
              current.teamName = winningInfo.teamName;
            }
            winsMap.set(winningId, current);
          }
        }

        const sortedWins = Array.from(winsMap.values()).sort(
          (a, b) => b.wins - a.wins,
        );

        setScoreboard(sortedWins);
      } catch (error) {
        console.error("Error fetching scoreboard:", error);
        setScoreboard([]);
      } finally {
        setIsLoadingScoreboard(false);
      }
    };

    fetchScoreboard();
  }, [groupId, group]);

  if (isLoadingHighlight) {
    return (
      <div className="min-h-screen animated-gradient flex items-center justify-center p-4">
        <div className="flex flex-col items-center justify-center gap-4 bg-background/90 p-8 rounded-2xl shadow-card">
          <div className="p-4 bg-primary rounded-full text-primary-foreground shadow-card">
            <Loader2 className="h-8 w-8 animate-spin" />
          </div>
          <p className="text-foreground font-semibold">
            {t("portal.loadingLatest")}
          </p>
        </div>
      </div>
    );
  }

  const showElo = hasFeature(groupId, group, "elo");
  const showParticipation = hasFeature(groupId, group, "participationLeaderboard");
  const showLeaderboard = showElo || showParticipation;

  return (
    <PublicPageShell currentSubPath="public" maxWidth="5xl">
      <div className="space-y-6 sm:space-y-8">
        <SportHeroBanner
          group={group}
          title={group?.name || "Bún Pay"}
          subtitle={t("portal.chooseAction")}
        />

        {/* PWA Install Banner */}
        <PWAInstallPrompt variant="banner" />

        {/* TẠM ẨN THEO YÊU CẦU: Vinh danh gần nhất & Bảng tỉ số */}
        {false && hasFeature(groupId, group, "ratings") && (
          <Card className="shadow-card overflow-hidden">
            <div className="bg-gradient-to-r from-amber-500 via-orange-400 to-yellow-400 p-4 text-white">
              <CardTitle className="text-lg">Vinh danh trận gần nhất</CardTitle>
              <CardDescription className="text-white/80">
                {highlight?.matchDateLabel || "Chưa có dữ liệu"}
              </CardDescription>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-4">
              <div className="p-4 rounded-xl bg-card/70 backdrop-blur shadow-inner">
                <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                  <Trophy className="h-5 w-5" />
                  <span className="font-semibold">Cầu thủ ấn tượng (vote)</span>
                </div>
                {isLoadingHighlight ? (
                  <p className="text-sm text-muted-foreground mt-2">
                    Đang tải...
                  </p>
                ) : highlight ? (
                  <div className="mt-2 space-y-1">
                    <p className="text-lg font-bold text-foreground">
                      {highlight.mvpName}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {highlight.mvpVotes} phiếu
                    </p>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground mt-2">
                    Chưa có dữ liệu.
                  </p>
                )}
              </div>

              <div className="p-4 rounded-xl bg-card/70 backdrop-blur shadow-inner">
                <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
                  <TrendingUp className="h-5 w-5" />
                  <span className="font-semibold">MVP (điểm cao nhất)</span>
                </div>
                {isLoadingHighlight ? (
                  <p className="text-sm text-muted-foreground mt-2">
                    Đang tải...
                  </p>
                ) : highlight ? (
                  <div className="mt-2 space-y-1">
                    <p className="text-lg font-bold text-foreground">
                      {highlight.topScorerNames.length > 0
                        ? highlight.topScorerNames.join(", ")
                        : "Chưa có"}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {highlight.topScorerFinal.toFixed(2)} điểm cuối /10{" "}
                      {highlight.topScorerNames.length > 1 && "(Đồng MVP)"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Peer: {highlight.topScorerPeer.toFixed(2)} /5 • Admin:{" "}
                      {highlight.hasAdminScore
                        ? `${highlight.topScorerAdmin.toFixed(2)} /5`
                        : "Chưa chấm"}
                    </p>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground mt-2">
                    Chưa có dữ liệu.
                  </p>
                )}
              </div>
            </div>
          </Card>
        )}

        {/* TẠM ẨN THEO YÊU CẦU: Bảng tỉ số */}
        {false && hasFeature(groupId, group, "scoring") && (
          <Card className="shadow-card">
            <CardHeader>
              <CardTitle>Bảng tỉ số</CardTitle>
            </CardHeader>
            <div className="px-4 pb-6">
              {isLoadingScoreboard ? (
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Đang tổng hợp dữ liệu...
                </div>
              ) : scoreboard.length >= 2 && scoreboard.length <= 2 ? (
                <div className="relative bg-muted/30 rounded-3xl border shadow-inner p-4 flex items-center justify-between gap-4">
                  {scoreboard.map((team) => (
                    <div
                      key={team.teamId}
                      className="flex-1 text-center space-y-1"
                    >
                      <p className="text-lg font-semibold text-foreground">
                        {team.teamName}
                      </p>
                      <p className="text-4xl font-extrabold text-primary">
                        {team.wins}
                      </p>
                    </div>
                  ))}
                  <div className="absolute left-1/2 -translate-x-1/2 text-center">
                    <div className="w-12 h-12 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-lg font-bold shadow">
                      VS
                    </div>
                  </div>
                </div>
              ) : scoreboard.length >= 3 ? (
                <div className="bg-muted/30 rounded-3xl border shadow-inner p-4 space-y-3">
                  {scoreboard.map((team, idx) => (
                    <div
                      key={team.teamId}
                      className="flex items-center justify-between px-3 py-2 rounded-xl bg-background/60"
                    >
                      <div className="flex items-center gap-3">
                        <span className="text-lg font-bold text-muted-foreground w-6 text-center">
                          {idx + 1}
                        </span>
                        <p className="text-lg font-semibold text-foreground">
                          {team.teamName}
                        </p>
                      </div>
                      <p className="text-3xl font-extrabold text-primary">
                        {team.wins}
                      </p>
                    </div>
                  ))}
                </div>
              ) : scoreboard.length === 1 ? (
                <div className="relative bg-muted/30 rounded-3xl border shadow-inner p-4 flex items-center justify-between gap-4">
                  {[
                    scoreboard[0],
                    { teamId: "pending", teamName: "Đang cập nhật", wins: 0 },
                  ].map((team) => (
                    <div
                      key={team.teamId}
                      className="flex-1 text-center space-y-1"
                    >
                      <p className="text-lg font-semibold text-foreground">
                        {team.teamName}
                      </p>
                      <p className="text-4xl font-extrabold text-primary">
                        {team.wins}
                      </p>
                    </div>
                  ))}
                  <div className="absolute left-1/2 -translate-x-1/2 text-center">
                    <div className="w-12 h-12 rounded-full bg-primary text-primary-foreground flex items-center justify-center text-lg font-bold shadow">
                      VS
                    </div>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Chưa có dữ liệu thống kê.
                </p>
              )}
            </div>
          </Card>
        )}

        <div
          className={
            showLeaderboard
              ? "grid grid-cols-1 lg:grid-cols-12 gap-6 items-start"
              : ""
          }
        >
          {/* BẢNG XẾP HẠNG (ELO CHO BÓNG ĐÁ / THAM GIA CHO CẦU LÔNG) */}
          {showLeaderboard && (
            <div className="lg:col-span-7 min-w-0">
              <EloLeaderboardCard maxDisplay={8} />
            </div>
          )}

          <div
            className={
              showLeaderboard
                ? "lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-3.5"
                : "grid grid-cols-1 sm:grid-cols-2 gap-4"
            }
          >
            {/* Quick Action Link for Elo / Participation Leaderboard */}
            {showLeaderboard && (
              <Link to={groupPath("public/elo")} className="block animate-fade-up" style={{ animationDelay: "50ms" }}>
                <Card className="shadow-card hover:shadow-card-hover active:scale-[0.98] transition-all cursor-pointer border-amber-500/25 hover:border-amber-500/50 bg-card">
                  <CardHeader className="flex flex-row items-center gap-4 p-4 sm:p-5">
                    <div className="h-11 w-11 shrink-0 rounded-xl bg-gradient-to-tr from-amber-500 via-orange-500 to-yellow-400 flex items-center justify-center shadow-sm text-white">
                      <Trophy className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <CardTitle className="text-base sm:text-lg">
                        {showParticipation ? t("participation.cardTitle") : t("portal.eloCardTitle")}
                      </CardTitle>
                      <CardDescription className="text-xs sm:text-sm line-clamp-2">
                        {showParticipation ? t("participation.cardDesc") : t("portal.eloCardDesc")}
                      </CardDescription>
                    </div>
                    <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
                  </CardHeader>
                </Card>
              </Link>
            )}

            <Link to={groupPath("public/attendance")} className="block animate-fade-up" style={{ animationDelay: "100ms" }}>
              <Card className="shadow-card hover:shadow-card-hover active:scale-[0.98] transition-all cursor-pointer hover:border-primary/40 bg-card">
                <CardHeader className="flex flex-row items-center gap-4 p-4 sm:p-5">
                  <div className="h-11 w-11 shrink-0 rounded-xl bg-primary flex items-center justify-center shadow-sm">
                    <CalendarCheck className="h-5 w-5 text-primary-foreground" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <CardTitle className="text-base sm:text-lg">{t("portal.attendanceCardTitle")}</CardTitle>
                    <CardDescription className="text-xs sm:text-sm line-clamp-2">
                      {t("portal.attendanceCardDesc")}
                    </CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
                </CardHeader>
              </Card>
            </Link>

            <Link to={groupPath("public/pay")} className="block animate-fade-up" style={{ animationDelay: "150ms" }}>
              <Card className="shadow-card hover:shadow-card-hover active:scale-[0.98] transition-all cursor-pointer hover:border-primary/40 bg-card">
                <CardHeader className="flex flex-row items-center gap-4 p-4 sm:p-5">
                  <div className="h-11 w-11 shrink-0 rounded-xl bg-primary flex items-center justify-center shadow-sm">
                    <CreditCard className="h-5 w-5 text-primary-foreground" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <CardTitle className="text-base sm:text-lg">{t("portal.payCardTitle")}</CardTitle>
                    <CardDescription className="text-xs sm:text-sm line-clamp-2">
                      {t("portal.payCardDesc")}
                    </CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
                </CardHeader>
              </Card>
            </Link>

            {/* Temporarily hidden by request: match history / ratings card */}
            {false && hasFeature(groupId, group, "ratings") && (
              <Link to={groupPath("public/ratings")} className="block animate-fade-up" style={{ animationDelay: "200ms" }}>
                <Card className="shadow-card hover:shadow-card-hover active:scale-[0.98] transition-all cursor-pointer hover:border-primary/40 bg-card">
                  <CardHeader className="flex flex-row items-center gap-4 p-4 sm:p-5">
                    <div className="h-11 w-11 shrink-0 rounded-xl bg-primary flex items-center justify-center shadow-sm">
                      <TrendingUp className="h-5 w-5 text-primary-foreground" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <CardTitle className="text-base sm:text-lg">{t("portal.ratingsCardTitle")}</CardTitle>
                      <CardDescription className="text-xs sm:text-sm line-clamp-2">
                        {t("portal.ratingsCardDesc")}
                      </CardDescription>
                    </div>
                    <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
                  </CardHeader>
                </Card>
              </Link>
            )}

            <button
              type="button"
              onClick={() => setNotifyDialogOpen(true)}
              className="block w-full text-left animate-fade-up"
              style={{ animationDelay: "250ms" }}
            >
              <Card className="shadow-card hover:shadow-card-hover active:scale-[0.98] transition-all cursor-pointer border-sky-500/25 hover:border-sky-500/50 bg-card">
                <CardHeader className="flex flex-row items-center gap-4 p-4 sm:p-5">
                  <div className="h-11 w-11 shrink-0 rounded-xl bg-sky-500 flex items-center justify-center shadow-sm text-white">
                    <Bell className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <CardTitle className="text-base sm:text-lg">{t("portal.notifyCardTitle")}</CardTitle>
                    <CardDescription className="text-xs sm:text-sm line-clamp-2">
                      {t("portal.notifyCardDesc")}
                    </CardDescription>
                  </div>
                  <ArrowRight className="h-4 w-4 text-muted-foreground shrink-0" />
                </CardHeader>
              </Card>
            </button>
          </div>
        </div>
      </div>

      <MemberNotifyDialog
        open={notifyDialogOpen}
        onOpenChange={setNotifyDialogOpen}
        groupId={groupId}
      />
    </PublicPageShell>
  );
};

export default PublicPortal;
