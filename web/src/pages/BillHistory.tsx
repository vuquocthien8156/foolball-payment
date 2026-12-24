import { useEffect, useState } from "react";
import { PageHeader } from "@/components/admin/PageHeader";
import { Link, useSearchParams } from "react-router-dom";
import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { apiRequest } from "@/lib/api";
import { Bill, billError, formatVnd, formatBillTimestamp, billStatusLabel, allocationStateLabel, billEventLabel } from "@/lib/bills";

const BillHistory = () => {
  const { groupId } = useGroup();
  const groupPath = useGroupPath();
  const [params] = useSearchParams();
  const memberId = params.get("memberId");
  const [bills, setBills] = useState<Bill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError("");
    apiRequest("GET", `/groups/${groupId}/bills`).then((data) => { if (!cancelled) setBills(data as Bill[]); })
      .catch((cause: unknown) => { if (!cancelled) setError(billError(cause)); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [groupId]);
  const visible = bills.filter((bill) => !memberId || bill.allocations.some((allocation) => allocation.memberId === memberId));
  return <div className="mx-auto max-w-4xl space-y-6"><PageHeader title="Lịch sử chia tiền" description="Mỗi khoản thu giữ nguyên danh sách thành viên và phần tiền tại thời điểm lập." actions={memberId ? <Link className="inline-flex min-h-9 items-center rounded-md border px-3 text-sm" to={groupPath("admin/bill-history")}>Xem tất cả thành viên</Link> : null} />
    {error ? <p role="alert">{error}</p> : loading ? <p role="status">Đang tải lịch sử…</p> : !visible.length ? <p>Chưa có lịch sử chia tiền.</p> : visible.map((bill) => <section key={bill.id} className="space-y-3 rounded-lg border p-4"><h2 className="font-semibold"><Link className="underline" to={groupPath(`admin/bills/${bill.id}`)}>{bill.title}</Link> <span className="text-sm font-normal">{bill.billingDate} · {billStatusLabel(bill)}</span></h2>{bill.allocations.filter((a) => !memberId || a.memberId === memberId).map((allocation) => <div key={allocation.memberId} className="flex items-start justify-between gap-3 border-t pt-2 text-sm"><div className="min-w-0"><p className="font-medium">{allocation.name}</p><p className="text-xs text-muted-foreground">{allocationStateLabel(allocation.state)} · {formatBillTimestamp(allocation.paidAt)}</p></div><p className="shrink-0 tabular-nums">{formatVnd(allocation.amountVnd)}</p></div>)}<details><summary className="cursor-pointer text-sm">Các thay đổi đã ghi nhận</summary><ol className="mt-3 space-y-2">{bill.events.filter((event) => !memberId || event.memberId === memberId || event.type === "created").map((event) => <li key={event.id} className="text-xs text-muted-foreground">{formatBillTimestamp(event.createdAt)} · {billEventLabel(event.type)} · {formatVnd(event.amountVnd)}{event.note ? ` · ${event.note}` : ""}</li>)}</ol></details></section>)}
  </div>;
};
export default BillHistory;
