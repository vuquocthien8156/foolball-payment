import { useMemo, useState } from "react";
import { formatVnd } from "@/lib/bills";
import { formatMatchDateTime } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  Wallet,
} from "lucide-react";

export interface ShareMemberSummary {
  readonly memberId: string | null;
  readonly name: string;
  readonly amount: number;
}

export interface OwnerReconciliationMatch {
  readonly id: string;
  readonly groupId: string;
  readonly groupName: string;
  readonly date: string | null;
  readonly venueName: string | null;
  readonly grossAmount: number;
  readonly totalAmount: number;
  readonly payosCollectedAmount: number;
  readonly ownerAutoPaidAmount: number;
  readonly manualCashAmount: number;
  readonly pendingShareAmount: number;
  readonly expectedPayosAmount: number;
  readonly missingFromBankAmount: number;
  readonly paidByMemberName: string;
  readonly isOwnerPayer: boolean;
  readonly pendingSharesCount: number;
  readonly paidOutAt?: string | null;
  readonly payoutNetAmount?: number | null;
  readonly payoutTransferMemo?: string | null;
  readonly ownerAutoPaidMembers?: readonly ShareMemberSummary[];
  readonly manualCashMembers?: readonly ShareMemberSummary[];
  readonly pendingMembers?: readonly ShareMemberSummary[];
}

export interface OwnerReconciliationSummary {
  readonly frontedMatchesCount: number;
  readonly frontedGroupsCount: number;
  readonly autoPaidOtherMatchesCount: number;
  readonly earlyPayoutMatchesCount?: number;
  readonly totalFrontedGross: number;
  readonly totalExpectedPayos: number;
  readonly totalPayosInBank: number;
  readonly totalPendingUncollected: number;
  readonly totalManualCashOutsidePayos: number;
  readonly totalMissingFromBank: number;
  readonly earlyPayoutPendingUncollected?: number;
  readonly earlyPayoutManualCashOutsidePayos?: number;
  readonly earlyPayoutMissingFromBank?: number;
  readonly totalReceivablePending?: number;
  readonly totalReceivableManualCash?: number;
  readonly totalReceivableFromMembers?: number;
  readonly ownerAutoPaidFrontedAmount: number;
  readonly ownerAutoPaidOtherAmount: number;
}

export interface OwnerReconciliationData {
  readonly summary: OwnerReconciliationSummary;
  readonly frontedMatches: readonly OwnerReconciliationMatch[];
  readonly earlyPayoutMatches?: readonly OwnerReconciliationMatch[];
  readonly autoPaidOtherMatches: readonly OwnerReconciliationMatch[];
}

interface OwnerReconciliationPanelProps {
  readonly data: OwnerReconciliationData | null | undefined;
  readonly actualBankBalance?: number | null;
  readonly holdingPayosInBank?: number;
  readonly settlingMatchId: string | null;
  readonly closingEarlyMatchId?: string | null;
  readonly batchClosing: boolean;
  readonly onCloseMatch: (match: OwnerReconciliationMatch) => void;
  readonly onCloseReadyMatches: (matches: readonly OwnerReconciliationMatch[]) => void;
  readonly onCloseEarlyMatch?: (match: OwnerReconciliationMatch) => void;
}

type SubView = "fronted" | "early_payout" | "auto_other";
type StatusFilter = "ALL" | "MISSING" | "MANUAL" | "READY";

function MemberChips({
  title,
  members,
  tone,
}: {
  readonly title: string;
  readonly members: readonly ShareMemberSummary[];
  readonly tone: "amber" | "slate";
}) {
  if (members.length === 0) return null;
  const boxClass =
    tone === "amber"
      ? "bg-amber-50/70 border-amber-200 text-amber-900 dark:bg-amber-950/30 dark:border-amber-900 dark:text-amber-200"
      : "bg-muted/40 border-border text-muted-foreground";
  return (
    <div className={`rounded-md border p-2 text-[11px] space-y-1 ${boxClass}`}>
      <p className="font-semibold">{title}</p>
      <div className="flex flex-wrap gap-1.5">
        {members.map((member, idx) => (
          <span
            key={`${member.memberId || member.name}_${idx}`}
            className="inline-flex items-center gap-1 rounded bg-background/80 px-1.5 py-0.5 border border-border/60 text-foreground"
          >
            <span>{member.name}</span>
            <span className="font-mono font-semibold">{formatVnd(member.amount)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

function getStatusBadge(match: OwnerReconciliationMatch) {
  if (match.missingFromBankAmount <= 0) {
    return (
      <Badge
        variant="outline"
        className="text-[10px] bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
      >
        Đủ tiền vào bank
      </Badge>
    );
  }
  if (match.manualCashAmount > 0 && match.pendingShareAmount > 0) {
    return (
      <Badge
        variant="outline"
        className="text-[10px] bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
      >
        Thiếu {formatVnd(match.missingFromBankAmount)} (có thu tay)
      </Badge>
    );
  }
  if (match.manualCashAmount > 0) {
    return (
      <Badge
        variant="outline"
        className="text-[10px] bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
      >
        Thu tay ngoài PayOS: {formatVnd(match.manualCashAmount)}
      </Badge>
    );
  }
  return (
    <Badge
      variant="outline"
      className="text-[10px] bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800"
    >
      Chưa thu PayOS: {formatVnd(match.pendingShareAmount)}
    </Badge>
  );
}

export function OwnerReconciliationPanel({
  data,
  actualBankBalance,
  holdingPayosInBank = 0,
  settlingMatchId,
  closingEarlyMatchId = null,
  batchClosing,
  onCloseMatch,
  onCloseReadyMatches,
  onCloseEarlyMatch,
}: OwnerReconciliationPanelProps) {
  const [subView, setSubView] = useState<SubView>("fronted");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [groupFilter, setGroupFilter] = useState<string>("ALL");
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const frontedMatches = useMemo(() => data?.frontedMatches ?? [], [data?.frontedMatches]);
  const earlyPayoutMatches = useMemo(
    () => data?.earlyPayoutMatches ?? [],
    [data?.earlyPayoutMatches],
  );
  const autoPaidOtherMatches = useMemo(
    () => data?.autoPaidOtherMatches ?? [],
    [data?.autoPaidOtherMatches],
  );

  const summary = data?.summary ?? {
    frontedMatchesCount: 0,
    frontedGroupsCount: 0,
    autoPaidOtherMatchesCount: 0,
    earlyPayoutMatchesCount: 0,
    totalFrontedGross: 0,
    totalExpectedPayos: 0,
    totalPayosInBank: 0,
    totalPendingUncollected: 0,
    totalManualCashOutsidePayos: 0,
    totalMissingFromBank: 0,
    earlyPayoutPendingUncollected: 0,
    earlyPayoutManualCashOutsidePayos: 0,
    earlyPayoutMissingFromBank: 0,
    totalReceivablePending: 0,
    totalReceivableManualCash: 0,
    totalReceivableFromMembers: 0,
    ownerAutoPaidFrontedAmount: 0,
    ownerAutoPaidOtherAmount: 0,
  };

  const earlyPayoutPending = summary.earlyPayoutPendingUncollected ?? 0;
  const totalReceivablePending =
    summary.totalReceivablePending ??
    summary.totalPendingUncollected + earlyPayoutPending;
  const totalReceivableManualCash =
    summary.totalReceivableManualCash ??
    summary.totalManualCashOutsidePayos + (summary.earlyPayoutManualCashOutsidePayos ?? 0);
  const pendingAutoOffsetOther = summary.ownerAutoPaidOtherAmount || 0;
  const totalReservedInBank = holdingPayosInBank + pendingAutoOffsetOther;
  const hasBankBalance = typeof actualBankBalance === "number" && !Number.isNaN(actualBankBalance);
  const freeCashAfterHolding = hasBankBalance ? actualBankBalance - totalReservedInBank : null;
  const projectedBankAfterPayos =
    freeCashAfterHolding !== null ? freeCashAfterHolding + totalReceivablePending : null;

  const groupOptions = useMemo(() => {
    const map = new Map<string, string>();
    const source =
      subView === "fronted"
        ? frontedMatches
        : subView === "early_payout"
          ? earlyPayoutMatches
          : autoPaidOtherMatches;
    source.forEach((m) => {
      if (m.groupId) map.set(m.groupId, m.groupName);
    });
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [subView, frontedMatches, earlyPayoutMatches, autoPaidOtherMatches]);

  const filteredFrontedMatches = useMemo(() => {
    return frontedMatches.filter((m) => {
      if (groupFilter !== "ALL" && m.groupId !== groupFilter) return false;
      if (statusFilter === "MISSING") return m.missingFromBankAmount > 0;
      if (statusFilter === "MANUAL") return m.manualCashAmount > 0;
      if (statusFilter === "READY") return m.missingFromBankAmount <= 0;
      return true;
    });
  }, [frontedMatches, groupFilter, statusFilter]);

  const filteredEarlyPayoutMatches = useMemo(() => {
    if (groupFilter === "ALL") return earlyPayoutMatches;
    return earlyPayoutMatches.filter((m) => m.groupId === groupFilter);
  }, [earlyPayoutMatches, groupFilter]);

  const filteredAutoOtherMatches = useMemo(() => {
    if (groupFilter === "ALL") return autoPaidOtherMatches;
    return autoPaidOtherMatches.filter((m) => m.groupId === groupFilter);
  }, [autoPaidOtherMatches, groupFilter]);

  const readyFrontedMatches = useMemo(
    () => frontedMatches.filter((m) => m.missingFromBankAmount <= 0),
    [frontedMatches],
  );

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const totalAutoPaid =
    summary.ownerAutoPaidFrontedAmount + summary.ownerAutoPaidOtherAmount;
  const collectRate =
    summary.totalExpectedPayos > 0
      ? Math.min(100, Math.round((summary.totalPayosInBank / summary.totalExpectedPayos) * 100))
      : 100;

  return (
    <div className="space-y-4">
      {/* Real Cash Truth Check */}
      {hasBankBalance && freeCashAfterHolding !== null && projectedBankAfterPayos !== null ? (
        <Card className="p-3.5 bg-sky-500/5 border-sky-500/30 shadow-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <p className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Wallet className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400" />
                Kiểm tra số tiền thực tế của bạn (đã gồm trận hoàn sớm)
              </p>
              <p className="text-[11px] text-muted-foreground">
                Chỉ cộng các khoản <strong>chưa trả (chờ về qua PayOS)</strong>; không cộng lẫn khoản thu tay ngoài PayOS.
              </p>
            </div>
            <div className="text-right">
              <p className="text-[10px] text-muted-foreground">Dự kiến trong bank (sau PayOS)</p>
              <p
                className={`text-lg font-bold font-mono ${
                  projectedBankAfterPayos >= 0
                    ? "text-emerald-700 dark:text-emerald-400"
                    : "text-rose-600 dark:text-rose-400"
                }`}
              >
                {formatVnd(projectedBankAfterPayos)}
              </p>
            </div>
          </div>

          <div className="space-y-1 text-[11px] font-mono bg-background/70 border rounded-md px-2.5 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-foreground font-semibold">
                {formatVnd(actualBankBalance)}
              </span>
              <span className="text-muted-foreground font-sans">(bank)</span>
              <span className="text-muted-foreground">−</span>
              <span className="text-amber-700 dark:text-amber-400 font-semibold">
                {formatVnd(holdingPayosInBank)}
              </span>
              <span className="text-muted-foreground font-sans">(giữ hộ PayOS)</span>
              {pendingAutoOffsetOther > 0 ? (
                <>
                  <span className="text-muted-foreground">−</span>
                  <span className="text-purple-700 dark:text-purple-400 font-semibold">
                    {formatVnd(pendingAutoOffsetOther)}
                  </span>
                  <span className="text-muted-foreground font-sans">(Auto-paid sắp bù)</span>
                </>
              ) : null}
              <span className="text-muted-foreground">=</span>
              <span className="text-foreground font-semibold">
                {formatVnd(freeCashAfterHolding)}
              </span>
              <span className="text-muted-foreground font-sans">(tiền của bạn trong bank lúc này)</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-foreground font-semibold">
                {formatVnd(freeCashAfterHolding)}
              </span>
              <span className="text-muted-foreground font-sans">(trong bank)</span>
              <span className="text-muted-foreground">+</span>
              <span className="text-rose-600 dark:text-rose-400 font-semibold">
                {formatVnd(totalReceivablePending)}
              </span>
              <span className="text-muted-foreground font-sans">(chờ về qua PayOS)</span>
              <span className="text-muted-foreground">=</span>
              <span
                className={`font-semibold ${
                  projectedBankAfterPayos >= 0
                    ? "text-emerald-700 dark:text-emerald-400"
                    : "text-rose-600 dark:text-rose-400"
                }`}
              >
                {formatVnd(projectedBankAfterPayos)}
              </span>
            </div>
          </div>

          {totalReceivableManualCash > 0 ? (
            <p className="text-[11px] text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>
                Ngoài ra có <strong>{formatVnd(totalReceivableManualCash)}</strong> thu tay ngoài PayOS
                (không cộng vào dự kiến trên) — mở <strong>Chi tiết</strong> để kiểm tra xem bạn đã nhận
                trực tiếp hay quản lý nhóm đang giữ.
              </span>
            </p>
          ) : null}
        </Card>
      ) : null}

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <Card
          className={`p-3 border shadow-xs space-y-1 ${
            totalReceivablePending > 0
              ? "bg-rose-500/10 border-rose-500/25"
              : "bg-emerald-500/5 border-emerald-500/20"
          }`}
        >
          <p className="text-[11px] font-medium text-rose-800 dark:text-rose-300">
            Chờ về qua PayOS:
          </p>
          <p className="text-base sm:text-lg font-bold text-rose-700 dark:text-rose-400">
            {formatVnd(totalReceivablePending)}
          </p>
          <p className="text-[10px] text-muted-foreground">
            Tự ứng: {formatVnd(summary.totalPendingUncollected)} · Hoàn sớm:{" "}
            {formatVnd(earlyPayoutPending)}
          </p>
          {totalReceivableManualCash > 0 ? (
            <p className="text-[10px] text-amber-700 dark:text-amber-400">
              Thu tay ngoài PayOS: {formatVnd(totalReceivableManualCash)} (riêng)
            </p>
          ) : null}
        </Card>

        <Card className="p-3 bg-amber-500/10 border-amber-500/25 shadow-xs space-y-1">
          <p className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
            Đang giữ hộ trong bank:
          </p>
          <p className="text-base sm:text-lg font-bold text-amber-700 dark:text-amber-400">
            {formatVnd(holdingPayosInBank)}
          </p>
          <p className="text-[10px] text-muted-foreground">
            PayOS đã vào bank của các trận chưa hoàn
          </p>
        </Card>

        <Card className="p-3 bg-emerald-500/10 border-emerald-500/20 shadow-xs space-y-1">
          <p className="text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
            Đã về bank (tự ứng {summary.frontedMatchesCount} trận):
          </p>
          <p className="text-base sm:text-lg font-bold text-emerald-700 dark:text-emerald-400">
            {formatVnd(summary.totalPayosInBank)}
          </p>
          <p className="text-[10px] text-emerald-700/80 dark:text-emerald-400/80">
            Đã ứng {formatVnd(summary.totalFrontedGross)} · Đạt {collectRate}%
          </p>
        </Card>

        <Card className="p-3 bg-purple-500/10 border-purple-500/20 shadow-xs space-y-1">
          <p className="text-[11px] font-medium text-purple-800 dark:text-purple-300">
            Phần bạn tự trừ (Auto-paid):
          </p>
          <p className="text-base sm:text-lg font-bold text-purple-700 dark:text-purple-400">
            {formatVnd(totalAutoPaid)}
          </p>
          <p className="text-[10px] text-purple-700/80 dark:text-purple-300/80">
            Trận bạn ứng: {formatVnd(summary.ownerAutoPaidFrontedAmount)} · Trận khác:{" "}
            {formatVnd(summary.ownerAutoPaidOtherAmount)}
          </p>
        </Card>
      </div>

      {/* Sub-view Switcher & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5">
        <div className="flex items-center gap-1.5 flex-wrap">
          <Button
            type="button"
            size="sm"
            variant={subView === "fronted" ? "default" : "outline"}
            className="h-7 text-xs px-2.5"
            onClick={() => {
              setSubView("fronted");
              setGroupFilter("ALL");
            }}
          >
            Trận bạn ứng ({frontedMatches.length})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={subView === "early_payout" ? "default" : "outline"}
            className="h-7 text-xs px-2.5"
            onClick={() => {
              setSubView("early_payout");
              setGroupFilter("ALL");
            }}
          >
            Hoàn sớm chờ thu ({earlyPayoutMatches.length})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={subView === "auto_other" ? "default" : "outline"}
            className="h-7 text-xs px-2.5"
            onClick={() => {
              setSubView("auto_other");
              setGroupFilter("ALL");
            }}
          >
            Auto-paid trận khác ({autoPaidOtherMatches.length})
          </Button>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {groupOptions.length > 1 ? (
            <Select value={groupFilter} onValueChange={setGroupFilter}>
              <SelectTrigger className="h-7 text-xs w-40">
                <SelectValue placeholder="Tất cả nhóm" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Tất cả nhóm ({groupOptions.length})</SelectItem>
                {groupOptions.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          {subView === "fronted" && readyFrontedMatches.length >= 2 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={batchClosing}
              className="h-7 text-xs text-emerald-700 border-emerald-300 hover:bg-emerald-50 dark:text-emerald-300 dark:border-emerald-800 dark:hover:bg-emerald-950/30 gap-1"
              onClick={() => onCloseReadyMatches(readyFrontedMatches)}
            >
              {batchClosing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" />
              )}
              Đóng {readyFrontedMatches.length} trận đã đủ
            </Button>
          ) : null}
        </div>
      </div>

      {/* Status filter pills for Fronted view */}
      {subView === "fronted" && frontedMatches.length > 0 ? (
        <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
          {(
            [
              ["ALL", `Tất cả (${frontedMatches.length})`],
              [
                "MISSING",
                `Còn thiếu (${frontedMatches.filter((m) => m.missingFromBankAmount > 0).length})`,
              ],
              [
                "MANUAL",
                `Có thu tay (${frontedMatches.filter((m) => m.manualCashAmount > 0).length})`,
              ],
              ["READY", `Đã đủ (${readyFrontedMatches.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setStatusFilter(key)}
              className={`px-2 py-0.5 rounded-full border transition-colors ${
                statusFilter === key
                  ? "bg-primary/10 border-primary/40 text-primary font-semibold"
                  : "bg-muted/30 border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      {/* List 1: Platform Owner Fronted Matches */}
      {subView === "fronted" ? (
        filteredFrontedMatches.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground border border-dashed rounded-lg space-y-1">
            <Wallet className="h-5 w-5 mx-auto text-muted-foreground/70" />
            <p className="font-medium text-foreground">
              {frontedMatches.length === 0
                ? "Không có trận nào bạn tự ứng đang chờ đối soát."
                : "Không có trận nào khớp bộ lọc hiện tại."}
            </p>
            <p className="text-[11px]">
              Lưu ý: Nếu bạn ứng tiền ở nhóm khác, hãy đảm bảo thành viên của bạn đã bật{" "}
              <strong>&ldquo;⭐ Tôi là thành viên này&rdquo;</strong> để hệ thống gom vào đây.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredFrontedMatches.map((match) => {
              const isExpanded = expandedIds.has(match.id);
              const pendingMembers = match.pendingMembers ?? [];
              const manualCashMembers = match.manualCashMembers ?? [];
              const hasDetails =
                pendingMembers.length > 0 ||
                manualCashMembers.length > 0 ||
                match.ownerAutoPaidAmount > 0;

              return (
                <Card key={match.id} className="p-3 space-y-2 shadow-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge variant="outline" className="text-[10px] bg-background">
                          {match.groupName}
                        </Badge>
                        <span className="text-xs font-semibold text-foreground">
                          {formatMatchDateTime(match.date)}
                        </span>
                        {match.venueName ? (
                          <span className="text-xs text-muted-foreground">
                            · {match.venueName}
                          </span>
                        ) : null}
                        {getStatusBadge(match)}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span>
                          Đã ứng:{" "}
                          <strong className="text-foreground">
                            {formatVnd(match.grossAmount)}
                          </strong>
                        </span>
                        <span>
                          Vào bank (PayOS):{" "}
                          <strong className="text-emerald-700 dark:text-emerald-400">
                            {formatVnd(match.payosCollectedAmount)}
                          </strong>
                        </span>
                        {match.ownerAutoPaidAmount > 0 ? (
                          <span>
                            Phần của bạn (Auto):{" "}
                            <strong className="text-purple-700 dark:text-purple-400">
                              {formatVnd(match.ownerAutoPaidAmount)}
                            </strong>
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {hasDetails ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 text-[11px] px-2 text-muted-foreground"
                          onClick={() => toggleExpand(match.id)}
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp className="h-3.5 w-3.5 mr-1" />
                              Thu gọn
                            </>
                          ) : (
                            <>
                              <ChevronDown className="h-3.5 w-3.5 mr-1" />
                              Chi tiết
                            </>
                          )}
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant={match.missingFromBankAmount <= 0 ? "default" : "outline"}
                        disabled={settlingMatchId === match.id || batchClosing}
                        className={`h-7 text-[11px] px-2.5 ${
                          match.missingFromBankAmount <= 0
                            ? "bg-emerald-600 hover:bg-emerald-700 text-white"
                            : "text-purple-700 border-purple-300 hover:bg-purple-50 dark:text-purple-300 dark:border-purple-800"
                        }`}
                        onClick={() => onCloseMatch(match)}
                      >
                        {settlingMatchId === match.id ? (
                          <Loader2 className="h-3 w-3 animate-spin mr-1" />
                        ) : (
                          <Check className="h-3 w-3 mr-1" />
                        )}
                        {match.missingFromBankAmount <= 0
                          ? "Đã đủ & Đóng"
                          : "Đóng đối soát"}
                      </Button>
                    </div>
                  </div>

                  {isExpanded ? (
                    <div className="pt-2 border-t space-y-2">
                      <div className="text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span>Mục tiêu vào bank: {formatVnd(match.expectedPayosAmount)}</span>
                        <span>·</span>
                        <span>PayOS đã nhận: {formatVnd(match.payosCollectedAmount)}</span>
                        {match.manualCashAmount > 0 ? (
                          <>
                            <span>·</span>
                            <span className="text-amber-700 dark:text-amber-300 font-medium inline-flex items-center gap-1">
                              <AlertTriangle className="h-3 w-3" />
                              Thu tay ngoài PayOS: {formatVnd(match.manualCashAmount)}
                            </span>
                          </>
                        ) : null}
                      </div>

                      <MemberChips
                        title={`⚠️ Thu tay ngoài PayOS (${manualCashMembers.length} người — quản lý nhóm đang giữ tiền mặt, chưa vào bank):`}
                        members={manualCashMembers}
                        tone="amber"
                      />
                      <MemberChips
                        title={`Chưa thanh toán (${pendingMembers.length} người):`}
                        members={pendingMembers}
                        tone="slate"
                      />
                    </div>
                  ) : null}
                </Card>
              );
            })}
          </div>
        )
      ) : subView === "early_payout" ? (
        /* List 2: Early-reimbursed matches still missing PayOS inflows */
        <div className="space-y-2.5">
          <div className="p-2.5 rounded-lg border bg-amber-50/50 dark:bg-amber-950/20 border-amber-200/70 dark:border-amber-900/50 text-[11px] text-muted-foreground flex items-start gap-2">
            <Info className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              Các trận trong 60 ngày gần đây bạn đã <strong>hoàn tiền sớm cho member</strong> nhưng
              chưa thu đủ qua PayOS. Trận sẽ tự rời danh sách khi PayOS thu đủ 100%; nếu chỉ còn phần
              thu tay đã đối soát xong ngoài đời, hãy bấm <strong>Đã đối soát</strong> để đóng.
            </span>
          </div>

          {filteredEarlyPayoutMatches.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground border border-dashed rounded-lg">
              Không có trận hoàn sớm nào đang thiếu tiền PayOS.
            </div>
          ) : (
            filteredEarlyPayoutMatches.map((match) => {
              const isExpanded = expandedIds.has(`early_${match.id}`);
              const pendingMembers = match.pendingMembers ?? [];
              const manualCashMembers = match.manualCashMembers ?? [];
              const hasDetails =
                pendingMembers.length > 0 ||
                manualCashMembers.length > 0 ||
                match.ownerAutoPaidAmount > 0;
              const paidOutLabel = match.paidOutAt
                ? new Date(match.paidOutAt).toLocaleString("vi-VN", {
                    hour: "2-digit",
                    minute: "2-digit",
                    day: "2-digit",
                    month: "2-digit",
                  })
                : null;

              return (
                <Card key={match.id} className="p-3 space-y-2 shadow-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge variant="outline" className="text-[10px] bg-background">
                          {match.groupName}
                        </Badge>
                        <span className="text-xs font-semibold text-foreground">
                          {formatMatchDateTime(match.date)}
                        </span>
                        {match.venueName ? (
                          <span className="text-xs text-muted-foreground">· {match.venueName}</span>
                        ) : null}
                        {getStatusBadge(match)}
                      </div>
                      <p className="text-[11px] text-muted-foreground flex flex-wrap gap-x-2.5 gap-y-0.5">
                        <span>
                          Đã hoàn cho:{" "}
                          <strong className="text-foreground">{match.paidByMemberName}</strong>
                          {(match.payoutNetAmount ?? 0) > 0
                            ? ` (${formatVnd(match.payoutNetAmount ?? 0)})`
                            : ""}
                          {paidOutLabel ? ` · ${paidOutLabel}` : ""}
                        </span>
                        <span>
                          Về bank (PayOS):{" "}
                          <strong className="text-emerald-600 dark:text-emerald-400">
                            {formatVnd(match.payosCollectedAmount)}
                          </strong>{" "}
                          / {formatVnd(match.expectedPayosAmount)}
                        </span>
                        {match.payoutTransferMemo ? (
                          <span className="font-mono">Mã: {match.payoutTransferMemo}</span>
                        ) : null}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {hasDetails ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 text-[11px] px-2 gap-1"
                          onClick={() => toggleExpand(`early_${match.id}`)}
                        >
                          {isExpanded ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                          Chi tiết
                        </Button>
                      ) : null}
                      {onCloseEarlyMatch ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={closingEarlyMatchId === match.id}
                          className="h-7 text-[11px] px-2.5 text-emerald-700 border-emerald-300 hover:bg-emerald-50 dark:text-emerald-300 dark:border-emerald-800"
                          onClick={() => onCloseEarlyMatch(match)}
                        >
                          {closingEarlyMatchId === match.id ? (
                            <Loader2 className="h-3 w-3 animate-spin mr-1" />
                          ) : (
                            <Check className="h-3 w-3 mr-1" />
                          )}
                          Đã đối soát
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {isExpanded && hasDetails ? (
                    <div className="space-y-2 pt-2 border-t">
                      <MemberChips
                        title={`Chưa thanh toán (${pendingMembers.length} người)`}
                        members={pendingMembers}
                        tone="slate"
                      />
                      <MemberChips
                        title={`Thu tay ngoài PayOS (${manualCashMembers.length} người — cần đối soát với quản lý nhóm)`}
                        members={manualCashMembers}
                        tone="amber"
                      />
                      {match.ownerAutoPaidAmount > 0 ? (
                        <p className="text-[11px] text-purple-700 dark:text-purple-400">
                          Phần của bạn (<code>SYSTEM_AUTO</code>):{" "}
                          <strong>{formatVnd(match.ownerAutoPaidAmount)}</strong>
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </Card>
              );
            })
          )}
        </div>
      ) : (
        /* List 3: Owner SYSTEM_AUTO shares in other people's fronted matches */
        <div className="space-y-2.5">
          <div className="p-2.5 rounded-lg border bg-purple-50/40 dark:bg-purple-950/20 border-purple-200/70 dark:border-purple-900/50 text-[11px] text-muted-foreground flex items-start gap-2">
            <Info className="h-4 w-4 text-purple-600 shrink-0 mt-0.5" />
            <span>
              Các trận dưới đây do <strong>người khác ứng tiền</strong>, nhưng bạn có tham gia nên phần
              của bạn được tự động đánh dấu Đã trả (<code>SYSTEM_AUTO</code>). Phần này không đi qua
              PayOS mà sẽ xuất từ số dư ngân hàng của bạn khi bạn hoàn tiền cho người ứng.
            </span>
          </div>

          {filteredAutoOtherMatches.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground border border-dashed rounded-lg">
              Hiện không có trận nào của người khác ứng mà phần của bạn bị đánh dấu{" "}
              <code>SYSTEM_AUTO</code>.
            </div>
          ) : (
            filteredAutoOtherMatches.map((match) => (
              <Card
                key={match.id}
                className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-xs"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <Badge variant="outline" className="text-[10px] bg-background">
                      {match.groupName}
                    </Badge>
                    <span className="text-xs font-semibold text-foreground">
                      {formatMatchDateTime(match.date)}
                    </span>
                    {match.venueName ? (
                      <span className="text-xs text-muted-foreground">· {match.venueName}</span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Người ứng: <strong className="text-foreground">{match.paidByMemberName}</strong>{" "}
                    · PayOS vào bank: {formatVnd(match.payosCollectedAmount)} /{" "}
                    {formatVnd(match.expectedPayosAmount)}
                  </p>
                </div>

                <div className="text-left sm:text-right shrink-0">
                  <p className="text-[10px] text-muted-foreground">Phần của bạn (SYSTEM_AUTO)</p>
                  <p className="text-sm font-bold text-purple-700 dark:text-purple-400">
                    {formatVnd(match.ownerAutoPaidAmount)}
                  </p>
                </div>
              </Card>
            ))
          )}
        </div>
      )}
    </div>
  );
}
