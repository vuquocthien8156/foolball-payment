import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { apiRequest } from "@/lib/api";
import { toast } from "@/hooks/use-toast";
import { cn, formatMatchDateTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  ExternalLink,
  Info,
  Loader2,
  RefreshCw,
  Search,
} from "lucide-react";

type Issue = "UNRECORDED" | "UNDERPAID" | "SHARE_UNPAID" | "PAYOS_ERROR" | "NO_LINK" | "OK";

type PayosTransaction = {
  amount: number;
  reference: string;
  description: string;
  transactionDateTime: string | null;
  counterAccountName: string | null;
  counterAccountNumber: string | null;
  counterAccountBankName: string | null;
};

type ReconcileRow = {
  orderCode: number;
  groupId: string | null;
  groupName: string;
  memberId: string | null;
  memberName: string;
  kind: "match" | "shared_bills";
  amount: number;
  localStatus: string;
  payosStatus: string | null;
  amountPaid: number | null;
  transactions: PayosTransaction[];
  payosError: string | null;
  createdAt: string | null;
  paidAt: string | null;
  matches: { id: string; date: string | null }[];
  shareProblems: { path: string; matchId: string | null; problem: "MISSING" | "NOT_PAID"; amount?: number }[];
  issue: Issue;
};

type ReconcileResponse = { days: number; rows: ReconcileRow[]; truncated: boolean; lookedUp: number };

type IssueFilter = "NEEDS_ACTION" | Issue | "ALL";

const ISSUE_META: Record<Issue, { label: string; hint: string; className: string }> = {
  UNRECORDED: {
    label: "Đã trả, chưa ghi nhận",
    hint: "PayOS báo đã nhận tiền nhưng hệ thống chưa đánh dấu đã trả.",
    className: "border-red-300 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300",
  },
  UNDERPAID: {
    label: "Trả thiếu",
    hint: "Thành viên chuyển ít hơn số tiền cần trả. Kiểm tra và xử lý thủ công.",
    className: "border-amber-300 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  },
  SHARE_UNPAID: {
    label: "Phần chia chưa cập nhật",
    hint: "Đơn đã trả nhưng có phần chia trong trận vẫn chưa trả hoặc đã bị chia lại.",
    className: "border-orange-300 bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300",
  },
  PAYOS_ERROR: {
    label: "Lỗi tra cứu PayOS",
    hint: "Không đọc được trạng thái từ PayOS. Thử tải lại.",
    className: "border-slate-300 bg-slate-50 text-slate-700 dark:border-border dark:bg-muted dark:text-foreground",
  },
  NO_LINK: {
    label: "Không có link PayOS",
    hint: "Link thanh toán chưa từng được tạo trên PayOS (tạo link bị lỗi), nên thành viên không thể trả qua đơn này. Nếu thành viên nói đã chuyển khoản, kiểm tra sao kê ngân hàng và ghi nhận thủ công.",
    className: "border-slate-300 bg-slate-50 text-slate-600 dark:border-border dark:bg-muted dark:text-muted-foreground",
  },
  OK: {
    label: "Khớp",
    hint: "Trạng thái PayOS và hệ thống khớp nhau.",
    className: "border-emerald-300 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  },
};

const PAYOS_STATUS_LABEL: Record<string, string> = {
  PAID: "Đã thanh toán",
  PENDING: "Chờ thanh toán",
  PROCESSING: "Đang xử lý",
  UNDERPAID: "Trả thiếu",
  CANCELLED: "Đã hủy",
  EXPIRED: "Hết hạn",
  FAILED: "Thất bại",
};

const LOCAL_STATUS_LABEL: Record<string, string> = {
  PAID: "Đã trả",
  PENDING: "Chưa trả",
  CANCELLED: "Đã hủy",
};

const RECORD_ERROR_TEXT: Record<string, string> = {
  SHARES_CHANGED: "Trận đã được chia lại tiền sau khi thanh toán. Hãy mở trận và đánh dấu đã trả thủ công.",
  PAYOS_NOT_PAID: "PayOS chưa báo thanh toán đủ cho đơn này.",
  GROUP_ACCESS_DENIED: "Bạn không có quyền quản lý nhóm này.",
  PAYMENT_NOT_FOUND: "Không tìm thấy đơn thanh toán.",
};

const formatMoney = (value: number | null | undefined) => `${Math.round(Number(value) || 0).toLocaleString("vi-VN")}đ`;
const formatDate = (iso: string | null) => {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" });
};

export type PayosReconcilePanelProps = {
  /** Groups the viewer can pick from. Hidden when `groupId` is fixed or the list has one item. */
  groups?: { id: string; name: string }[];
  /** Lock the panel to one group (e.g. from the Matches page). */
  groupId?: string;
  /** Lock the panel to one member. */
  memberId?: string;
  memberName?: string;
  /** Load at mount instead of waiting for the button. */
  autoLoad?: boolean;
  /** Called after a payment was recorded. */
  onRecorded?: (orderCode: number) => void;
};

export function PayosReconcilePanel({ groups = [], groupId, memberId, memberName, autoLoad = false, onRecorded }: PayosReconcilePanelProps) {
  const [days, setDays] = useState("30");
  const [groupFilter, setGroupFilter] = useState(groupId || "ALL");
  const [issueFilter, setIssueFilter] = useState<IssueFilter>("NEEDS_ACTION");
  const [payosStatusFilter, setPayosStatusFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [data, setData] = useState<ReconcileResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRow, setConfirmRow] = useState<ReconcileRow | null>(null);
  const [recording, setRecording] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ days });
      const scopedGroup = groupId || (groupFilter !== "ALL" ? groupFilter : "");
      if (scopedGroup) params.set("groupId", scopedGroup);
      if (memberId) params.set("memberId", memberId);
      setData((await apiRequest("GET", `/platform/payos/reconcile?${params}`)) as ReconcileResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Không tải được dữ liệu PayOS");
    } finally {
      setLoading(false);
    }
  }, [days, groupFilter, groupId, memberId]);

  useEffect(() => {
    if (autoLoad) load();
    // Only the first mount; later loads come from the button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const counts = useMemo(() => {
    const result: Record<Issue, number> = { UNRECORDED: 0, UNDERPAID: 0, SHARE_UNPAID: 0, PAYOS_ERROR: 0, NO_LINK: 0, OK: 0 };
    (data?.rows || []).forEach((row) => { result[row.issue] += 1; });
    return result;
  }, [data]);
  const needsAction = counts.UNRECORDED + counts.UNDERPAID + counts.SHARE_UNPAID + counts.PAYOS_ERROR;

  const visibleRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.rows || []).filter((row) => {
      if (issueFilter === "NEEDS_ACTION" && (row.issue === "OK" || row.issue === "NO_LINK")) return false;
      if (issueFilter !== "NEEDS_ACTION" && issueFilter !== "ALL" && row.issue !== issueFilter) return false;
      if (payosStatusFilter !== "ALL" && (row.payosStatus || "NONE") !== payosStatusFilter) return false;
      if (!term) return true;
      const haystack = [
        row.memberName, row.groupName, String(row.orderCode),
        ...row.transactions.flatMap((t) => [t.counterAccountName, t.counterAccountNumber, t.reference, t.description]),
      ].filter(Boolean).join(" ").toLowerCase();
      return haystack.includes(term);
    });
  }, [data, issueFilter, payosStatusFilter, search]);

  const record = async (row: ReconcileRow) => {
    setRecording(row.orderCode);
    try {
      await apiRequest("POST", `/platform/payos/reconcile/${row.orderCode}/record`);
      setData((prev) => prev && {
        ...prev,
        rows: prev.rows.map((r) => (r.orderCode === row.orderCode ? { ...r, localStatus: "PAID", issue: "OK" } : r)),
      });
      toast({ title: "Đã ghi nhận thanh toán", description: `${row.memberName || "Thành viên"} · ${formatMoney(row.amount)} · đơn #${row.orderCode}` });
      onRecorded?.(row.orderCode);
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      toast({ variant: "destructive", title: "Không ghi nhận được", description: RECORD_ERROR_TEXT[code] || code || "Lỗi không xác định" });
    } finally {
      setRecording(null);
      setConfirmRow(null);
    }
  };

  const showGroupSelect = !groupId && groups.length > 1;
  const issueChips: { value: IssueFilter; label: string; count: number }[] = [
    { value: "NEEDS_ACTION", label: "Cần xử lý", count: needsAction },
    { value: "UNRECORDED", label: "Chưa ghi nhận", count: counts.UNRECORDED },
    { value: "UNDERPAID", label: "Trả thiếu", count: counts.UNDERPAID },
    { value: "SHARE_UNPAID", label: "Phần chia lệch", count: counts.SHARE_UNPAID },
    { value: "PAYOS_ERROR", label: "Lỗi PayOS", count: counts.PAYOS_ERROR },
    { value: "NO_LINK", label: "Không có link", count: counts.NO_LINK },
    { value: "ALL", label: "Tất cả", count: data?.rows.length || 0 },
  ];

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-200">
        <Info className="h-4 w-4 shrink-0 mt-0.5" />
        <p>
          So sánh từng đơn thanh toán PayOS với trạng thái trong hệ thống
          {memberName ? <> cho <b>{memberName}</b></> : null}. Chỉ gồm giao dịch qua link/QR PayOS — chuyển khoản thẳng vào tài khoản ngân hàng không có ở đây.
        </p>
      </div>

      {/* Server filters + load */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="sm:w-[140px]" aria-label="Khoảng thời gian">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="7">7 ngày qua</SelectItem>
            <SelectItem value="30">30 ngày qua</SelectItem>
            <SelectItem value="90">90 ngày qua</SelectItem>
          </SelectContent>
        </Select>
        {showGroupSelect && (
          <Select value={groupFilter} onValueChange={setGroupFilter}>
            <SelectTrigger className="sm:w-[200px]" aria-label="Nhóm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">Tất cả nhóm</SelectItem>
              {groups.map((g) => (
                <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <Button onClick={load} disabled={loading} className="gap-2 sm:ml-auto">
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : data ? <RefreshCw className="h-4 w-4" /> : <CloudDownload className="h-4 w-4" />}
          {loading ? "Đang tải từ PayOS..." : data ? "Tải lại" : "Tải từ PayOS"}
        </Button>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" /> {error}</span>
          <Button size="sm" variant="outline" onClick={load} disabled={loading}>Thử lại</Button>
        </div>
      )}

      {!data && !loading && !error && (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          <CloudDownload className="mx-auto mb-2 h-8 w-8 opacity-60" />
          Bấm <b>Tải từ PayOS</b> để kiểm tra các khoản thành viên báo đã trả.
        </div>
      )}

      {loading && !data && (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => <div key={i} className="h-20 animate-pulse rounded-lg bg-muted" />)}
        </div>
      )}

      {data && (
        <>
          {data.truncated && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              Có quá nhiều đơn chưa trả — chỉ kiểm tra {data.lookedUp} đơn mới nhất. Hãy chọn khoảng thời gian ngắn hơn hoặc lọc theo nhóm.
            </div>
          )}

          {/* Client filters */}
          <div className="flex flex-wrap gap-1.5">
            {issueChips.map((chip) => (
              <button
                key={chip.value}
                type="button"
                onClick={() => setIssueFilter(chip.value)}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                  issueFilter === chip.value ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                )}
              >
                {chip.label} <span className="opacity-70">({chip.count})</span>
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm tên, mã đơn, tên/số TK người chuyển, mã giao dịch..."
                className="pl-8"
              />
            </div>
            <Select value={payosStatusFilter} onValueChange={setPayosStatusFilter}>
              <SelectTrigger className="sm:w-[180px]" aria-label="Trạng thái PayOS">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">Mọi trạng thái PayOS</SelectItem>
                {Object.entries(PAYOS_STATUS_LABEL).map(([value, label]) => (
                  <SelectItem key={value} value={value}>{label}</SelectItem>
                ))}
                <SelectItem value="NONE">Không tra cứu (đã trả)</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {visibleRows.length === 0 ? (
            <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
              <CheckCircle2 className="mx-auto mb-2 h-8 w-8 text-emerald-500" />
              {data.rows.length === 0
                ? `Không có đơn PayOS nào trong ${data.days} ngày qua.`
                : issueFilter === "NEEDS_ACTION" && !search && payosStatusFilter === "ALL"
                  ? "Tất cả đơn đều khớp với PayOS. Không có gì cần xử lý."
                  : "Không có đơn nào khớp bộ lọc."}
            </div>
          ) : (
            <div className="space-y-2">
              {visibleRows.map((row) => (
                <ReconcileCard
                  key={row.orderCode}
                  row={row}
                  recording={recording === row.orderCode}
                  onRecord={() => setConfirmRow(row)}
                  onRetry={load}
                />
              ))}
            </div>
          )}
        </>
      )}

      <AlertDialog open={!!confirmRow} onOpenChange={(open) => { if (!open && recording === null) setConfirmRow(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Ghi nhận thanh toán PayOS?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm">
                {confirmRow && (
                  <>
                    <p>
                      Đơn <b>#{confirmRow.orderCode}</b> của <b>{confirmRow.memberName || "thành viên"}</b> ({formatMoney(confirmRow.amount)}).
                    </p>
                    <p>Hệ thống sẽ kiểm tra lại với PayOS, đánh dấu các phần chia là <b>Đã trả</b> và cộng tiền vào số dư ngân hàng (chỉ một lần).</p>
                  </>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={recording !== null}>Hủy</AlertDialogCancel>
            <AlertDialogAction
              disabled={recording !== null}
              onClick={(e) => { e.preventDefault(); if (confirmRow) record(confirmRow); }}
            >
              {recording !== null && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Ghi nhận
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ReconcileCard({ row, recording, onRecord, onRetry }: { row: ReconcileRow; recording: boolean; onRecord: () => void; onRetry: () => void }) {
  const meta = ISSUE_META[row.issue];
  const billsPath = row.groupId && row.kind === "shared_bills" ? `/g/${row.groupId}/admin/bills` : null;
  return (
    <div className={cn("rounded-lg border bg-card p-3 text-sm", row.issue === "UNRECORDED" && "border-red-300 dark:border-red-900")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold truncate">{row.memberName || "Không rõ thành viên"}</div>
          <div className="text-xs text-muted-foreground">
            {row.groupName} · #{row.orderCode} · {row.kind === "shared_bills" ? "Hóa đơn chung" : "Tiền trận"} · {formatDate(row.createdAt)}
          </div>
        </div>
        <div className="text-right">
          <div className="font-bold tabular-nums">{formatMoney(row.amount)}</div>
          <Badge variant="outline" className={cn("mt-1 text-[10px] font-medium", meta.className)} title={meta.hint}>
            {meta.label}
          </Badge>
        </div>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-md bg-muted/50 px-2 py-1.5">
          <div className="text-muted-foreground">Hệ thống</div>
          <div className="font-medium">{LOCAL_STATUS_LABEL[row.localStatus] || row.localStatus}</div>
        </div>
        <div className="rounded-md bg-muted/50 px-2 py-1.5">
          <div className="text-muted-foreground">PayOS</div>
          <div className="font-medium">
            {row.payosStatus ? PAYOS_STATUS_LABEL[row.payosStatus] || row.payosStatus : row.payosError ? "Lỗi tra cứu" : row.issue === "NO_LINK" ? "Không có link" : "Không cần tra cứu"}
            {row.amountPaid !== null && row.amountPaid > 0 && row.amountPaid !== row.amount && (
              <span className="text-amber-700 dark:text-amber-300"> · đã nhận {formatMoney(row.amountPaid)}</span>
            )}
          </div>
        </div>
      </div>

      {row.issue !== "OK" && <p className="mt-2 text-xs text-muted-foreground">{meta.hint}</p>}
      {row.issue === "PAYOS_ERROR" && row.payosError && (
        <p className="mt-1 break-words text-xs text-muted-foreground">Chi tiết: {row.payosError}</p>
      )}

      {row.transactions.length > 0 && (
        <div className="mt-2 space-y-1">
          {row.transactions.map((t, i) => (
            <div key={`${t.reference}-${i}`} className="rounded-md border border-dashed px-2 py-1.5 text-xs">
              <div className="flex justify-between gap-2">
                <span className="font-medium truncate">
                  {t.counterAccountName || "Người chuyển ẩn danh"}
                  {t.counterAccountBankName ? ` · ${t.counterAccountBankName}` : ""}
                  {t.counterAccountNumber ? ` · ${t.counterAccountNumber}` : ""}
                </span>
                <span className="font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">+{formatMoney(t.amount)}</span>
              </div>
              <div className="text-muted-foreground truncate" title={t.description}>
                {t.transactionDateTime || "—"}{t.reference ? ` · Mã GD ${t.reference}` : ""}{t.description ? ` · ${t.description}` : ""}
              </div>
            </div>
          ))}
        </div>
      )}

      {row.shareProblems.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-xs text-orange-700 dark:text-orange-300">
          {row.shareProblems.map((p) => (
            <li key={p.path}>
              {p.problem === "MISSING" ? "Phần chia đã bị xóa/chia lại" : `Phần chia ${formatMoney(p.amount)} vẫn chưa trả`}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {row.issue === "UNRECORDED" && (
          <Button size="sm" onClick={onRecord} disabled={recording} className="gap-1.5">
            {recording ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            Ghi nhận
          </Button>
        )}
        {row.issue === "PAYOS_ERROR" && (
          <Button size="sm" variant="outline" onClick={onRetry} className="gap-1.5">
            <RefreshCw className="h-3.5 w-3.5" /> Thử lại
          </Button>
        )}
        {row.groupId && row.matches.map((m) => (
          <Button key={m.id} size="sm" variant="ghost" asChild className="h-8 gap-1 px-2 text-xs">
            <Link to={`/g/${row.groupId}/admin/matches?matchId=${m.id}`}>
              <ExternalLink className="h-3.5 w-3.5" /> Trận {m.date ? formatMatchDateTime(m.date) : m.id}
            </Link>
          </Button>
        ))}
        {billsPath && (
          <Button size="sm" variant="ghost" asChild className="h-8 gap-1 px-2 text-xs">
            <Link to={billsPath}><ExternalLink className="h-3.5 w-3.5" /> Hóa đơn</Link>
          </Button>
        )}
      </div>
    </div>
  );
}
