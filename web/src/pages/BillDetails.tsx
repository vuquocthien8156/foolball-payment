import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { apiRequest } from "@/lib/api";
import { Bill, billError, formatVnd, formatBillTimestamp, billStatusLabel, allocationStateLabel, billEventLabel } from "@/lib/bills";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SHEET_ON_PHONE } from "@/lib/utils";
import { MoreHorizontal } from "lucide-react";

const BillDetails = () => {
  const { groupId } = useGroup();
  const groupPath = useGroupPath();
  const { billId = "" } = useParams();
  const [bill, setBill] = useState<Bill | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<{ id: string; action: "confirm" | "reverse" } | null>(null);
  const [note, setNote] = useState("");
  const [reference, setReference] = useState("");
  const [reminderPreview, setReminderPreview] = useState("");
  const [voidReason, setVoidReason] = useState("");
  const [isVoidOpen, setIsVoidOpen] = useState(false);
  const load = useCallback(async (): Promise<void> => { setBill(await apiRequest("GET", `/groups/${groupId}/bills/${billId}`) as Bill); }, [groupId, billId]);
  useEffect(() => {
    let cancelled = false;
    setBill(null); setError(""); setSelected(null); setReminderPreview(""); setIsVoidOpen(false);
    apiRequest("GET", `/groups/${groupId}/bills/${billId}`).then((data) => { if (!cancelled) setBill(data as Bill); })
      .catch((cause: unknown) => { if (!cancelled) setError(billError(cause)); });
    return () => { cancelled = true; };
  }, [groupId, billId]);
  const handlePayment = async (): Promise<void> => {
    if (!selected || (selected.action === "reverse" && !note.trim())) return;
    setBusy(true); setError("");
    try {
      await apiRequest("POST", `/groups/${groupId}/bills/${billId}/payments`, { memberId: selected.id, action: selected.action, note, transferReference: reference, requestId: crypto.randomUUID() });
      setSelected(null); setNote(""); setReference(""); await load();
    } catch (cause: unknown) { setError(billError(cause)); }
    finally { setBusy(false); }
  };
  const previewReminder = async (): Promise<void> => {
    setBusy(true); setError("");
    try { const result = await apiRequest("GET", `/groups/${groupId}/bills/${billId}/reminder-preview`) as { text: string }; setReminderPreview(result.text); }
    catch (cause: unknown) { setError(billError(cause)); } finally { setBusy(false); }
  };
  const sendReminder = async (): Promise<void> => {
    setBusy(true); setError("");
    try { await apiRequest("POST", `/groups/${groupId}/bills/${billId}/reminders`, { requestId: crypto.randomUUID() }); setReminderPreview(""); await load(); }
    catch (cause: unknown) { setError(billError(cause)); } finally { setBusy(false); }
  };
  const voidBill = async (): Promise<void> => {
    setBusy(true); setError("");
    try { await apiRequest("POST", `/groups/${groupId}/bills/${billId}/void`, { reason: voidReason }); setVoidReason(""); setIsVoidOpen(false); await load(); }
    catch (cause: unknown) { setError(billError(cause)); } finally { setBusy(false); }
  };
  const [settlingTier, setSettlingTier] = useState<1 | 2 | null>(null);
  const [settleRef, setSettleRef] = useState("");
  const [settleNote, setSettleNote] = useState("");

  const handleSettle = async (tier: 1 | 2): Promise<void> => {
    setBusy(true); setError("");
    try {
      await apiRequest("POST", `/groups/${groupId}/bills/${billId}/settle-tier${tier}`, {
        reference: settleRef,
        note: settleNote,
      });
      setSettlingTier(null); setSettleRef(""); setSettleNote("");
      await load();
    } catch (cause: unknown) { setError(billError(cause)); }
    finally { setBusy(false); }
  };
  const selectedName = bill?.allocations.find((a) => a.memberId === selected?.id)?.name;
  const dialogError = error ? <p role="alert" className="rounded-lg border border-destructive p-3 text-sm">{error}</p> : null;
  return <div className="mx-auto max-w-5xl space-y-6">
    <Link className="text-sm underline" to={groupPath("admin/bills")}>Quay lại khoản thu</Link>
    {error ? <p role="alert" className="rounded-lg border border-destructive p-3">{error}</p> : null}
    {!bill ? !error ? <p role="status">Đang tải khoản thu…</p> : null : <>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-muted-foreground">{bill.billingDate} · {bill.source === "subscription" ? "Khoản thu định kỳ" : "Khoản thu một lần"}</p>
          <h1 className="text-2xl font-bold">{bill.title}</h1>
          <p className="mt-1 text-sm">Hạn thanh toán {bill.dueDate} · {billStatusLabel(bill)}</p>
        </div>
        <div className="flex items-center gap-2">
          {bill.state === "open" ? <Button variant="outline" disabled={busy} onClick={() => void previewReminder()}>Nhắc thanh toán</Button> : null}
          {bill.state !== "voided" ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="Thao tác khác"><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end"><DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => { setError(""); setIsVoidOpen(true); }}>Hủy khoản thu sai</DropdownMenuItem></DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </header>
      {bill.subsidy?.amountVnd ? (
        <div className="flex items-center justify-between rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-800 dark:text-amber-300">
          <div className="flex items-center gap-2">
            <span>🎁</span>
            <span>
              <strong>Khoản tài trợ: {formatVnd(bill.subsidy.amountVnd)}</strong>
              {bill.subsidy.sponsorName ? ` · Nguồn: ${bill.subsidy.sponsorName}` : ""}
              {bill.subsidy.targetMemberId
                ? ` (Dành riêng cho ${bill.allocations.find((a) => a.memberId === bill.subsidy?.targetMemberId)?.name || bill.subsidy.targetMemberId})`
                : " (Đã giảm đều cho toàn bộ thành viên)"}
            </span>
          </div>
          {bill.splitMode === "percentage" && <span className="text-xs font-semibold">Chia theo %</span>}
        </div>
      ) : null}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[["Tổng chi phí", bill.amountVnd], ["Phần của người ứng tiền", bill.summary.payerContribution], ["Đã nhận chuyển khoản", bill.summary.confirmedReimbursements], ["Còn phải thu", bill.summary.outstanding]].map(([label, amount]) => <div key={label} className="rounded-lg border p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-1 font-semibold">{formatVnd(Number(amount))}</p></div>)}</div>

      <Card><CardHeader><CardTitle className="flex flex-wrap items-baseline justify-between gap-2"><span>Theo dõi thanh toán</span><span className="text-sm font-normal text-muted-foreground">{bill.allocations.filter((a) => a.state !== "unpaid").length}/{bill.allocations.length} đã đóng · còn lại {formatVnd(bill.summary.outstanding)}</span></CardTitle></CardHeader><CardContent className="space-y-3">{[...bill.allocations].sort((a, b) => Number(b.state === "unpaid") - Number(a.state === "unpaid")).map((allocation) => <div key={allocation.memberId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3"><div><div className="flex items-center gap-2"><p className="font-medium">{allocation.name}</p>{allocation.percentage !== undefined ? <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-primary/10 text-primary">{allocation.percentage}%</span> : null}{allocation.subsidyDiscountVnd ? <span className="text-[11px] font-medium px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-400">Đã giảm {formatVnd(allocation.subsidyDiscountVnd)}</span> : null}</div><p className="text-sm">{formatVnd(allocation.amountVnd)} · {allocationStateLabel(allocation.state)}</p><p className="text-xs text-muted-foreground">{formatBillTimestamp(allocation.paidAt)}</p></div>{allocation.state !== "covered_by_payer" && bill.state !== "voided" ? <Button disabled={busy} variant="outline" onClick={() => { setSelected({ id: allocation.memberId, action: allocation.state === "paid" ? "reverse" : "confirm" }); setNote(""); setReference(""); }}>{allocation.state === "paid" ? "Điều chỉnh" : "Xác nhận đã nhận tiền"}</Button> : null}</div>)}</CardContent></Card>
      {bill.reconciliation ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex flex-wrap items-center justify-between gap-2">
              <span>Đối soát & Hoàn tiền cho người ứng</span>
              <span className="text-xs font-normal text-muted-foreground">
                Tổng hóa đơn: {formatVnd(bill.amountVnd)}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {bill.reconciliation.tier1Payout ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                <div>
                  <p className="font-medium text-sm">
                    {bill.reconciliation.tier1Payout.recipientRole === "GROUP_MANAGER"
                      ? `Tầng 1 (Super Admin ➔ Quản trị viên nhóm): ${bill.reconciliation.tier1Payout.recipientName}`
                      : `Hoàn tiền trực tiếp cho người ứng: ${bill.reconciliation.tier1Payout.recipientName}`}
                  </p>
                  <p className="text-sm">
                    Số tiền cần hoàn: <strong className="text-primary">{formatVnd(bill.reconciliation.tier1Payout.amountVnd)}</strong>
                    {" · "}
                    <span className={bill.reconciliation.tier1Payout.status === "SETTLED" ? "text-emerald-600 font-medium" : "text-amber-600 font-medium"}>
                      {bill.reconciliation.tier1Payout.status === "SETTLED" ? "✓ Đã chuyển hoàn" : "Chờ hoàn tiền"}
                    </span>
                  </p>
                  {bill.reconciliation.tier1Payout.settledAt ? (
                    <p className="text-xs text-muted-foreground">
                      Đã hoàn lúc: {formatBillTimestamp(bill.reconciliation.tier1Payout.settledAt)}
                      {bill.reconciliation.tier1Payout.transactionReference ? ` · Mã GD: ${bill.reconciliation.tier1Payout.transactionReference}` : ""}
                    </p>
                  ) : null}
                </div>
                {bill.reconciliation.tier1Payout.status !== "SETTLED" && bill.state !== "voided" ? (
                  <Button size="sm" disabled={busy} onClick={() => { setSettlingTier(1); setSettleRef(""); setSettleNote(""); }}>
                    Xác nhận đã hoàn tiền
                  </Button>
                ) : null}
              </div>
            ) : null}

            {bill.reconciliation.tier2Payout ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 bg-muted/30">
                <div>
                  <p className="font-medium text-sm">
                    Tầng 2 (Quản trị viên ➔ Thành viên ứng): {bill.reconciliation.tier2Payout.memberName}
                  </p>
                  <p className="text-sm">
                    Số tiền cần hoàn nội bộ: <strong className="text-primary">{formatVnd(bill.reconciliation.tier2Payout.amountVnd)}</strong>
                    {" · "}
                    <span className={bill.reconciliation.tier2Payout.status === "SETTLED" ? "text-emerald-600 font-medium" : "text-amber-600 font-medium"}>
                      {bill.reconciliation.tier2Payout.status === "SETTLED" ? "✓ Đã chuyển hoàn nội bộ" : "Chờ hoàn tiền nội bộ"}
                    </span>
                  </p>
                  {bill.reconciliation.tier2Payout.settledAt ? (
                    <p className="text-xs text-muted-foreground">
                      Đã hoàn lúc: {formatBillTimestamp(bill.reconciliation.tier2Payout.settledAt)}
                    </p>
                  ) : null}
                </div>
                {bill.reconciliation.tier2Payout.status !== "SETTLED" && bill.state !== "voided" ? (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => { setSettlingTier(2); setSettleRef(""); setSettleNote(""); }}>
                    Xác nhận đã hoàn cho Member
                  </Button>
                ) : null}
              </div>
            ) : null}

            {settlingTier ? (
              <form className="space-y-3 rounded-lg border p-3 bg-background" onSubmit={(e) => { e.preventDefault(); void handleSettle(settlingTier); }}>
                <p className="text-sm font-medium">Xác nhận đã hoàn tiền {settlingTier === 1 ? "Tầng 1" : "Tầng 2"}</p>
                <div>
                  <Label htmlFor="settle-ref">Mã giao dịch ngân hàng (không bắt buộc)</Label>
                  <Input id="settle-ref" autoFocus value={settleRef} onChange={(e) => setSettleRef(e.target.value)} placeholder="VD: FT123456789" />
                </div>
                <div>
                  <Label htmlFor="settle-note">Ghi chú (không bắt buộc)</Label>
                  <Input id="settle-note" value={settleNote} onChange={(e) => setSettleNote(e.target.value)} />
                </div>
                <div className="flex gap-2">
                  <Button size="sm" disabled={busy}>{busy ? "Đang lưu…" : "Lưu đối soát"}</Button>
                  <Button size="sm" type="button" variant="outline" onClick={() => setSettlingTier(null)}>Hủy</Button>
                </div>
              </form>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
      <Card><CardHeader><CardTitle>Lịch sử</CardTitle></CardHeader><CardContent><ol className="space-y-3">{[...bill.events].sort((a, b) => a.createdAt.seconds - b.createdAt.seconds).map((event) => <li key={event.id} className="border-l-2 pl-3 text-sm"><p className="font-medium">{billEventLabel(event.type)} · {formatVnd(event.amountVnd)}{event.memberId ? ` · ${bill.allocations.find((a) => a.memberId === event.memberId)?.name || event.memberId}` : ""}</p><p className="text-xs text-muted-foreground">{formatBillTimestamp(event.createdAt)} · {event.actorUid}</p>{event.note ? <p>{event.note}</p> : null}</li>)}</ol></CardContent></Card>

      <Dialog open={Boolean(selected)} onOpenChange={(open) => !open && !busy && setSelected(null)}>
        <DialogContent className={SHEET_ON_PHONE}>
          <DialogHeader>
            <DialogTitle>{selected?.action === "reverse" ? "Điều chỉnh xác nhận nhầm" : "Xác nhận tiền đã nhận"} · {selectedName}</DialogTitle>
            <DialogDescription>Hãy kiểm tra tài khoản ngân hàng trước. Thao tác này chỉ ghi nhận tiền đã nhận, không thực hiện chuyển tiền.</DialogDescription>
          </DialogHeader>
          {dialogError}
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void handlePayment(); }}>
            <div><Label htmlFor="payment-reference">Mã giao dịch ngân hàng (không bắt buộc)</Label><Input id="payment-reference" maxLength={100} value={reference} onChange={(event) => setReference(event.target.value)} /></div>
            <div><Label htmlFor="payment-note">{selected?.action === "reverse" ? "Lý do điều chỉnh" : "Ghi chú (không bắt buộc)"}</Label><Input id="payment-note" maxLength={500} value={note} required={selected?.action === "reverse"} onChange={(event) => setNote(event.target.value)} /></div>
            <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => setSelected(null)}>Hủy</Button><Button disabled={busy}>{busy ? "Đang lưu…" : "Xác nhận"}</Button></div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(reminderPreview)} onOpenChange={(open) => !open && !busy && setReminderPreview("")}>
        <DialogContent className={SHEET_ON_PHONE}>
          <DialogHeader>
            <DialogTitle>Nội dung nhắc thanh toán</DialogTitle>
            <DialogDescription>Gửi đến Telegram/Slack đang bật. Hệ thống kiểm tra lại các phần chưa thanh toán trước khi gửi.</DialogDescription>
          </DialogHeader>
          {dialogError}
          <pre className="max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words rounded-lg border p-3 font-sans text-sm">{reminderPreview}</pre>
          <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => setReminderPreview("")}>Hủy</Button><Button disabled={busy} onClick={() => void sendReminder()}>Gửi nhắc thanh toán</Button></div>
        </DialogContent>
      </Dialog>

      <Dialog open={isVoidOpen} onOpenChange={(open) => !open && !busy && setIsVoidOpen(false)}>
        <DialogContent className={SHEET_ON_PHONE}>
          <DialogHeader>
            <DialogTitle>Hủy khoản thu sai</DialogTitle>
            <DialogDescription>Lịch sử vẫn được giữ lại. Hãy hoàn các khoản đã nhận và ghi nhận điều chỉnh trước khi hủy.</DialogDescription>
          </DialogHeader>
          {dialogError}
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void voidBill(); }}>
            <div><Label htmlFor="void-reason">Lý do</Label><Input id="void-reason" maxLength={500} required value={voidReason} onChange={(event) => setVoidReason(event.target.value)} /></div>
            {bill.summary.confirmedReimbursements > 0 ? <p className="text-sm text-muted-foreground">Còn khoản đã nhận nên chưa hủy được.</p> : null}
            <Button variant="destructive" className="w-full" disabled={busy || !voidReason.trim() || bill.summary.confirmedReimbursements > 0}>Hủy khoản thu và dừng nhắc</Button>
          </form>
        </DialogContent>
      </Dialog>
    </>}
  </div>;
};
export default BillDetails;
