import { formatVnd } from "@/lib/bills";

export interface AnomalyMatchInput {
  readonly id: string;
  readonly date?: string | null;
  readonly grossAmount?: number;
  readonly totalAmount?: number;
  readonly subsidyAmount?: number;
  readonly netPayoutAmount?: number;
  readonly totalShareAmount?: number;
  readonly payosCollectedAmount?: number;
  readonly ownerAutoPaidAmount?: number;
  readonly manualCashAmount?: number;
  readonly pendingShareAmount?: number;
  readonly isManagerPayer?: boolean;
  readonly isOwnerPayer?: boolean;
  readonly isFullyCollected?: boolean;
  readonly manualCashMembers?: readonly { readonly name: string; readonly amount: number }[];
  readonly payoutRecipient?: {
    readonly accountNumber?: string;
    readonly source?: string;
  } | null;
}

export type AnomalyCode =
  | "MANUAL_CASH"
  | "BANK_SHORTFALL"
  | "SHARE_MISMATCH"
  | "GROUP_FALLBACK_ACCOUNT"
  | "DUPLICATE_MATCH";

export type AnomalySeverity = "critical" | "warning";

export interface MatchAnomaly {
  readonly code: AnomalyCode;
  readonly severity: AnomalySeverity;
  readonly label: string;
  readonly detail: string;
}

function getDateKey(dateValue?: string | null): string | null {
  if (!dateValue) return null;
  const parsed = new Date(dateValue);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(parsed);
}

/**
 * Inspects a non-owner match for financial or setup anomalies before the
 * Platform Owner transfers a reimbursement.
 */
export function getMatchAnomalies(
  match: AnomalyMatchInput,
  groupMatches: readonly AnomalyMatchInput[] = [],
): readonly MatchAnomaly[] {
  if (match.isOwnerPayer) return [];

  const anomalies: MatchAnomaly[] = [];
  const gross = Math.round(Number(match.grossAmount ?? match.totalAmount) || 0);
  const subsidy = Math.round(Number(match.subsidyAmount) || 0);
  const netPayout = Math.round(Number(match.netPayoutAmount ?? gross) || 0);
  const totalShares = Math.round(Number(match.totalShareAmount) || 0);
  const payosIn = Math.round(Number(match.payosCollectedAmount) || 0);
  const ownerAuto = Math.round(Number(match.ownerAutoPaidAmount) || 0);
  const manualCash = Math.round(Number(match.manualCashAmount) || 0);

  if (manualCash > 0) {
    const names = (match.manualCashMembers ?? [])
      .map((m) => `${m.name} (${formatVnd(m.amount)})`)
      .join(", ");
    anomalies.push({
      code: "MANUAL_CASH",
      severity: "critical",
      label: `Thu tay ngoài PayOS: ${formatVnd(manualCash)}`,
      detail: names
        ? `Quản lý đánh dấu đã thu tay ngoài PayOS: ${names}. Tiền này chưa vào bank của bạn.`
        : "Có phần chia được đánh dấu thu tay ngoài PayOS (tiền chưa vào bank của bạn).",
    });
  }

  const bankCoverage = payosIn + ownerAuto;
  const shortfall = Math.max(0, netPayout - bankCoverage);
  if (shortfall > 0) {
    anomalies.push({
      code: "BANK_SHORTFALL",
      severity: "critical",
      label: `Thiếu vào bank: -${formatVnd(shortfall)}`,
      detail:
        subsidy > 0
          ? `Cần chuyển ${formatVnd(netPayout)}, nhưng PayOS + phần bạn tự trừ mới có ${formatVnd(bankCoverage)} (trận có trợ giá ${formatVnd(subsidy)}).`
          : `Cần chuyển ${formatVnd(netPayout)}, nhưng PayOS + phần bạn tự trừ mới có ${formatVnd(bankCoverage)}. Hoàn ngay sẽ bị hụt quỹ bank.`,
    });
  }

  const expectedShareSum = Math.max(0, gross - subsidy);
  if (totalShares === 0 && gross > 0) {
    anomalies.push({
      code: "SHARE_MISMATCH",
      severity: "warning",
      label: "Chưa chia tiền (0đ)",
      detail: "Trận chưa có danh sách phần chia của thành viên dù tiền sân > 0.",
    });
  } else if (Math.abs(totalShares - expectedShareSum) > 500) {
    anomalies.push({
      code: "SHARE_MISMATCH",
      severity: "warning",
      label: `Tổng chia (${formatVnd(totalShares)}) ≠ Tiền sân (${formatVnd(expectedShareSum)})`,
      detail: "Tổng tiền chia cho thành viên không khớp với chi phí sân sau trợ giá.",
    });
  }

  if (!match.isManagerPayer && match.payoutRecipient?.source === "group") {
    anomalies.push({
      code: "GROUP_FALLBACK_ACCOUNT",
      severity: "warning",
      label: "Dùng TK chủ nhóm (chưa có TK riêng người ứng)",
      detail: "Người ứng chưa cài tài khoản nhận riêng, QR sẽ chuyển về tài khoản mặc định của nhóm.",
    });
  }

  const dateKey = getDateKey(match.date);
  if (dateKey && gross > 0) {
    const duplicateCount = groupMatches.filter(
      (other) =>
        !other.isOwnerPayer &&
        Math.round(Number(other.grossAmount ?? other.totalAmount) || 0) === gross &&
        getDateKey(other.date) === dateKey,
    ).length;
    if (duplicateCount > 1) {
      anomalies.push({
        code: "DUPLICATE_MATCH",
        severity: "warning",
        label: "Nghi trùng trận",
        detail: `Có ${duplicateCount} trận đang mở trong nhóm cùng ngày ${dateKey} và cùng số tiền ${formatVnd(gross)}.`,
      });
    }
  }

  return anomalies;
}

/**
 * A match is truly safe for 1-click "Đã thu đủ" payout only when there are no
 * unpaid shares, no manual cash outside PayOS, and PayOS + owner auto-paid cover the payout.
 */
export function isMatchSafeForAutoPayout(
  match: AnomalyMatchInput,
  groupMatches: readonly AnomalyMatchInput[] = [],
): boolean {
  if (match.isOwnerPayer || !match.isFullyCollected) return false;
  const anomalies = getMatchAnomalies(match, groupMatches);
  return !anomalies.some((a) => a.severity === "critical" || a.code === "SHARE_MISMATCH" || a.code === "DUPLICATE_MATCH");
}
