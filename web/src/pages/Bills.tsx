import { useEffect, useState } from "react";
import { PageHeader } from "@/components/admin/PageHeader";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { apiRequest } from "@/lib/api";
import {
  Bill,
  BillInput,
  BillMember,
  Subscription,
  SubscriptionInput,
  billError,
  formatVnd,
  billStatusLabel,
} from "@/lib/bills";
import { BillForm } from "@/components/BillForm";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { toast } from "@/hooks/use-toast";
import {
  Repeat,
  Receipt,
  Bell,
  Send,
  PlusCircle,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  Play,
  ChevronRight,
  Loader2,
  MoreHorizontal,
} from "lucide-react";

interface TelegramConfig {
  configured: boolean;
  enabled: boolean;
  chatId?: string;
  chatTitle?: string;
  events?: string[];
  topicId?: number | null;
  lastTestAt?: { seconds: number } | null;
}

const Bills = () => {
  const { groupId } = useGroup();
  const groupPath = useGroupPath();
  const navigate = useNavigate();

  // The URL holds the active tab so the side menu and the phone tab row stay in step.
  const { search } = useLocation();
  const currentTab = new URLSearchParams(search).get("tab") || "recurring";

  const [bills, setBills] = useState<Bill[]>([]);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [members, setMembers] = useState<BillMember[]>([]);
  const [telegramConfig, setTelegramConfig] = useState<TelegramConfig | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // One-time bill creation state
  const [creatingOneOff, setCreatingOneOff] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const [month, setMonth] = useState(() =>
    new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).slice(0, 7)
  );

  // Subscription editing & resuming state
  const [editingSub, setEditingSub] = useState<Subscription | "new" | null>(null);
  const [draftSubId, setDraftSubId] = useState(() => crypto.randomUUID());
  const [resumingSubId, setResumingSubId] = useState<string | null>(null);
  const [resumeMonth, setResumeMonth] = useState("");
  const [isRunningNow, setIsRunningNow] = useState(false);

  // Telegram reminder settings state
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgEvents, setTgEvents] = useState<string[]>(["opened"]);
  const [tgDirty, setTgDirty] = useState(false);

  const loadData = async (): Promise<void> => {
    setLoading(true);
    setError("");
    try {
      const [billsData, membersData, subsData, tgData] = await Promise.all([
        apiRequest("GET", `/groups/${groupId}/bills`),
        apiRequest("GET", `/groups/${groupId}/bills/members`),
        apiRequest("GET", `/groups/${groupId}/subscriptions`),
        apiRequest("GET", `/groups/${groupId}/settings/telegram`).catch(() => null),
      ]);
      setBills(billsData as Bill[]);
      setMembers(membersData as BillMember[]);
      setSubscriptions(subsData as Subscription[]);
      if (tgData) {
        const cfg = tgData as TelegramConfig;
        setTelegramConfig(cfg);
        setTgEnabled(Boolean(cfg.enabled));
        setTgEvents(cfg.events && cfg.events.length > 0 ? cfg.events : ["opened"]);
      }
    } catch (cause: unknown) {
      setError(billError(cause));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [groupId]);

  const handleTabChange = (newTab: string): void => {
    navigate(groupPath(`admin/bills?tab=${newTab}`), { replace: true });
  };

  // One-time bill handler
  const handleCreate = async (input: BillInput): Promise<void> => {
    setBusy(true);
    try {
      const created = (await apiRequest("POST", `/groups/${groupId}/bills`, {
        ...input,
        requestId,
      })) as { id: string };
      toast({ title: "Đã tạo khoản thu thành công" });
      navigate(groupPath(`admin/bills/${created.id}`));
    } catch (cause: unknown) {
      toast({
        variant: "destructive",
        title: "Không thể tạo khoản thu",
        description: billError(cause),
      });
    } finally {
      setBusy(false);
    }
  };

  // Subscription handlers
  const handleSaveSub = async (input: SubscriptionInput): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      const sid = editingSub && editingSub !== "new" ? editingSub.id : draftSubId;
      await apiRequest("PUT", `/groups/${groupId}/subscriptions/${sid}`, input);
      await apiRequest("POST", `/groups/${groupId}/subscriptions/run-now`).catch(() => {});
      setEditingSub(null);
      setDraftSubId(crypto.randomUUID());
      toast({ title: "Đã lưu khoản thu định kỳ" });
      await loadData();
    } catch (cause: unknown) {
      setError(billError(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleSub = async (sub: Subscription): Promise<void> => {
    if (!sub.enabled && !resumeMonth) return;
    setBusy(true);
    setError("");
    try {
      await apiRequest(
        "POST",
        `/groups/${groupId}/subscriptions/${sub.id}/${sub.enabled ? "pause" : "resume"}`,
        { startMonth: resumeMonth }
      );
      setResumingSubId(null);
      setResumeMonth("");
      toast({
        title: sub.enabled ? "Đã tạm dừng khoản thu định kỳ" : "Đã tiếp tục khoản thu định kỳ",
      });
      await loadData();
    } catch (cause: unknown) {
      setError(billError(cause));
    } finally {
      setBusy(false);
    }
  };

  const handleRunNow = async (): Promise<void> => {
    setIsRunningNow(true);
    try {
      const res = (await apiRequest("POST", `/groups/${groupId}/subscriptions/run-now`)) as Array<{ period: string; ok: boolean }>;
      const createdCount = Array.isArray(res) ? res.filter((r) => r.ok).length : 0;
      toast({
        title: "Đã chạy tạo kỳ thu",
        description: createdCount > 0 ? `Đã tạo ${createdCount} kỳ thu mới.` : "Tất cả các kỳ thu đã được cập nhật mới nhất.",
      });
      await loadData();
    } catch (cause: unknown) {
      toast({
        variant: "destructive",
        title: "Lỗi chạy tạo kỳ thu",
        description: billError(cause),
      });
    } finally {
      setIsRunningNow(false);
    }
  };

  // Telegram settings handlers
  const handleSaveTelegram = async (): Promise<void> => {
    if (!telegramConfig) return;
    setBusy(true);
    try {
      await apiRequest("PUT", `/groups/${groupId}/settings/telegram`, {
        enabled: tgEnabled,
        events: tgEvents,
        topicId: telegramConfig.topicId ?? null,
      });
      setTgDirty(false);
      toast({ title: "Đã lưu cài đặt nhắc nợ tự động" });
      await loadData();
    } catch (cause: unknown) {
      toast({
        variant: "destructive",
        title: "Không thể lưu cài đặt",
        description: billError(cause),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSendSampleBill = async (): Promise<void> => {
    setBusy(true);
    try {
      await apiRequest("POST", `/groups/${groupId}/settings/telegram-sample-bill`, {});
      toast({
        title: "Đã gửi mẫu bill thử",
        description: "Vui lòng kiểm tra tin nhắn trong nhóm chat Telegram của bạn.",
      });
    } catch (cause: unknown) {
      toast({
        variant: "destructive",
        title: "Không thể gửi mẫu bill thử",
        description: billError(cause),
      });
    } finally {
      setBusy(false);
    }
  };

  const isFullReminder =
    tgEvents.includes("opened") && tgEvents.includes("due") && tgEvents.includes("overdue");

  // Calculations for visible monthly bills
  const visibleBills = bills.filter((bill) => bill.billingDate.startsWith(month));
  const outstandingTotal = visibleBills.reduce(
    (sum, bill) => sum + bill.summary.outstanding,
    0
  );

  const reminderLabelFor = (mode?: string, hour = 9): string => {
    if (mode === "bill_only") return `Chỉ gửi khi có Bill · ${hour}:00`;
    if (mode === "full") return `Nhắc đầy đủ · ${hour}:00`;
    if (mode === "none") return "Tắt thông báo";
    return `Nhắc theo nhóm (${isFullReminder ? "Đầy đủ" : "Khi có bill"}) · ${hour}:00`;
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        title={currentTab === "monthly" ? "Kỳ thu & Một lần" : currentTab === "reminders" ? "Nhắc nợ tự động" : "Thu định kỳ"}
        description={
          currentTab === "monthly"
            ? "Bấm vào một khoản thu để xem ai đã đóng và đối soát."
            : currentTab === "reminders"
              ? "Chế độ thông báo Telegram mặc định của nhóm."
              : "Tự động tạo khoản thu và nhắc nợ hằng tháng."
        }
        actions={
          currentTab === "monthly" ? (
            <Button onClick={() => setCreatingOneOff(true)}>
              <PlusCircle className="mr-1.5 h-4 w-4" />
              Thu một lần
            </Button>
          ) : currentTab === "reminders" ? (
            telegramConfig?.chatId ? (
              <div className="flex items-center gap-1.5 rounded-full bg-sky-500/10 px-3 py-1 text-xs font-medium text-sky-700 dark:text-sky-400">
                <span className="h-2 w-2 rounded-full bg-sky-500" />
                Telegram: {tgEnabled ? (isFullReminder ? "Nhắc đầy đủ" : "Chỉ khi có bill") : "Đang tắt"}
              </div>
            ) : null
          ) : (
            <>
              <Button onClick={() => setEditingSub("new")}>
                <PlusCircle className="mr-1.5 h-4 w-4" />
                Thêm khoản thu định kỳ
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" aria-label="Thao tác khác" disabled={busy || isRunningNow}>
                    {isRunningNow ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreHorizontal className="h-4 w-4" />}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem disabled={busy || isRunningNow} onSelect={() => void handleRunNow()}>
                    <Play className="mr-2 h-4 w-4" />
                    Chạy tạo kỳ thu ngay
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )
        }
      />

      {error ? (
        <div className="flex items-center gap-2 rounded-lg bg-destructive/10 p-4 text-sm text-destructive" role="alert">
          <AlertCircle className="h-4 w-4" />
          <span>{error}</span>
        </div>
      ) : null}

      {/* Main Tabbed Interface */}
      <Tabs value={currentTab} onValueChange={handleTabChange} className="space-y-6">
        <TabsList className="h-auto w-full max-w-lg justify-start overflow-x-auto md:hidden">
          <TabsTrigger value="recurring" className="flex min-h-9 shrink-0 flex-1 items-center gap-2">
            <Repeat className="h-4 w-4" />
            <span>Thu định kỳ</span>
          </TabsTrigger>
          <TabsTrigger value="monthly" className="flex min-h-9 shrink-0 flex-1 items-center gap-2">
            <Receipt className="h-4 w-4" />
            <span>Kỳ thu & Một lần</span>
          </TabsTrigger>
          <TabsTrigger value="reminders" className="flex min-h-9 shrink-0 flex-1 items-center gap-2">
            <Bell className="h-4 w-4" />
            <span>Nhắc nợ tự động</span>
          </TabsTrigger>
        </TabsList>

        {/* ================= TAB 1: THU ĐỊNH KỲ (DEFAULT) ================= */}
        <TabsContent value="recurring" className="space-y-5">
          <Sheet
            open={Boolean(editingSub)}
            onOpenChange={(open) => {
              if (!open && !busy) setEditingSub(null);
            }}
          >
            <SheetContent
              className="w-full overflow-y-auto sm:max-w-2xl"
              onInteractOutside={(event) => event.preventDefault()}
            >
              <SheetHeader className="mb-4 text-left">
                <SheetTitle>
                  {editingSub === "new" ? "Thêm khoản thu định kỳ" : "Sửa khoản thu định kỳ"}
                </SheetTitle>
                <SheetDescription>
                  {editingSub === "new"
                    ? "Điền phần cơ bản; mở Nâng cao nếu cần chia khác."
                    : "Thay đổi áp dụng cho các kỳ sau, không đổi bill đã tạo."}
                </SheetDescription>
              </SheetHeader>
              {error ? (
                <p className="mb-3 rounded-lg bg-destructive/10 p-3 text-sm text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
              {editingSub ? (
                <BillForm
                  key={editingSub === "new" ? "new" : editingSub.id}
                  recurring
                  members={members}
                  busy={busy}
                  initial={editingSub === "new" ? undefined : editingSub}
                  onSave={handleSaveSub}
                />
              ) : null}
            </SheetContent>
          </Sheet>

          {loading ? (
            <p role="status" className="py-8 text-center text-sm text-muted-foreground">
              Đang tải khoản thu định kỳ…
            </p>
          ) : !subscriptions.length ? (
            <div className="rounded-lg border border-dashed p-10 text-center">
              <Repeat className="mx-auto h-8 w-8 text-muted-foreground/50" />
              <p className="mt-2 font-medium">Chưa có khoản thu định kỳ nào.</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Bấm "Thêm khoản thu định kỳ" ở đầu trang để tạo gói thu Netflix hoặc dịch vụ dùng chung hằng tháng.
              </p>
            </div>
          ) : (
            <ul className="divide-y rounded-lg border bg-card">
              {subscriptions.map((sub) => {
                const perPerson = Math.floor(sub.amountVnd / (sub.participantIds.length || 1));
                return (
                  <li key={sub.id} className="space-y-2 p-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <p className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">{sub.title}</span>
                          {!sub.enabled ? (
                            <span className="rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">Đã tạm dừng</span>
                          ) : null}
                        </p>
                        <p className="text-sm">
                          <strong>{formatVnd(sub.amountVnd)}</strong>
                          <span className="text-muted-foreground">
                            , {sub.splitMode === "percentage" ? "chia theo %" : `${formatVnd(perPerson)} / người`},{" "}
                            {sub.participantIds.length} người
                            {sub.subsidy?.amountVnd ? `, trợ giá ${formatVnd(sub.subsidy.amountVnd)}` : ""}
                          </span>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Thu ngày {sub.billingDay}, kỳ tiếp {sub.nextPeriod}. {reminderLabelFor(sub.reminderMode, sub.reminderHour)}
                        </p>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          aria-label={`Chỉnh sửa các kỳ sau của ${sub.title}`}
                          onClick={() => setEditingSub(sub)}
                        >
                          Sửa
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={busy}
                          onClick={() => (sub.enabled ? void handleToggleSub(sub) : setResumingSubId(sub.id))}
                        >
                          {sub.enabled ? "Tạm dừng" : "Tiếp tục"}
                        </Button>
                      </div>
                    </div>

                    {sub.lastError ? (
                      <p className="rounded bg-destructive/10 p-2 text-xs text-destructive" role="alert">
                        Lỗi kỳ trước: {billError(new Error(sub.lastError))}
                      </p>
                    ) : null}

                    {resumingSubId === sub.id ? (
                      <form
                        className="flex flex-wrap items-end gap-2 rounded-lg border bg-muted/30 p-3 mt-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleToggleSub(sub);
                        }}
                      >
                        <div className="space-y-1">
                          <Label htmlFor={`resume-${sub.id}`} className="text-xs">
                            Tiếp tục từ tháng
                          </Label>
                          <Input
                            id={`resume-${sub.id}`}
                            type="month"
                            min={sub.nextPeriod}
                            value={resumeMonth}
                            onChange={(e) => setResumeMonth(e.target.value)}
                            required
                            className="h-8 text-xs"
                          />
                        </div>
                        <Button size="sm" disabled={busy || !resumeMonth}>
                          Xác nhận tiếp tục
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          type="button"
                          onClick={() => setResumingSubId(null)}
                        >
                          Hủy
                        </Button>
                      </form>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </TabsContent>

        {/* ================= TAB 2: KỲ THU & MỘT LẦN ================= */}
        <TabsContent value="monthly" className="space-y-5">
          {/* Month selector & Outstanding Summary */}
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border bg-card p-4 shadow-sm">
            <label className="flex items-center gap-2 text-sm font-medium">
              <span>Tháng thu tiền:</span>
              <Input
                aria-label="Tháng thu tiền"
                type="month"
                className="h-9 w-40"
                value={month}
                onChange={(e) => setMonth(e.target.value)}
              />
            </label>
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">Còn phải thu:</span>
              <span className="text-base font-bold text-destructive">
                {formatVnd(outstandingTotal)}
              </span>
            </div>
          </div>

          <Sheet
            open={creatingOneOff}
            onOpenChange={(open) => {
              if (!open && !busy) setCreatingOneOff(false);
            }}
          >
            <SheetContent
              className="w-full overflow-y-auto sm:max-w-2xl"
              onInteractOutside={(event) => event.preventDefault()}
            >
              <SheetHeader className="mb-4 text-left">
                <SheetTitle>Thu một lần</SheetTitle>
                <SheetDescription>Chi phí phát sinh một lần (liên hoan, mua đồ chung...).</SheetDescription>
              </SheetHeader>
              {creatingOneOff ? (
                <BillForm members={members} busy={busy} recurring={false} onSave={handleCreate} />
              ) : null}
            </SheetContent>
          </Sheet>

          {loading ? (
            <p role="status" className="py-8 text-center text-sm text-muted-foreground">
              Đang tải khoản thu…
            </p>
          ) : !visibleBills.length ? (
            <div className="rounded-lg border border-dashed p-10 text-center">
              <Receipt className="mx-auto h-8 w-8 text-muted-foreground/50" />
              <p className="mt-2 font-medium">Chưa có khoản thu nào trong tháng {month}.</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Khoản thu định kỳ sẽ tự động sinh bill vào ngày thu, hoặc bạn có thể tạo bill một lần ngay bây giờ.
              </p>
            </div>
          ) : (
            <ul className="divide-y rounded-lg border bg-card">
              {visibleBills.map((bill) => {
                const paidCount = bill.allocations.filter((a) => a.state !== "unpaid").length;
                const perPerson = Math.floor(bill.amountVnd / (bill.allocations.length || 1));
                return (
                  <li key={bill.id}>
                    <Link
                      to={groupPath(`admin/bills/${bill.id}`)}
                      className="flex items-center gap-3 p-4 transition-colors hover:bg-muted/50"
                    >
                      <span className="min-w-0 flex-1 space-y-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">{bill.title}</span>
                          <span className="rounded bg-muted px-2 py-0.5 text-xs">{billStatusLabel(bill)}</span>
                        </span>
                        <span className="block text-sm">
                          <strong>{formatVnd(bill.amountVnd)}</strong>
                          <span className="text-muted-foreground">
                            , {bill.splitMode === "percentage" ? "chia theo %" : `${formatVnd(perPerson)} / người`}
                            {bill.subsidy?.amountVnd ? `, trợ giá ${formatVnd(bill.subsidy.amountVnd)}` : ""}
                          </span>
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          Hạn {bill.dueDate}. {reminderLabelFor(bill.reminderMode)}
                        </span>
                      </span>
                      <span className="shrink-0 text-right text-sm">
                        <strong className="block text-destructive">{formatVnd(bill.summary.outstanding)}</strong>
                        <span className="text-xs text-muted-foreground">
                          {paidCount}/{bill.allocations.length} đã đóng
                        </span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </TabsContent>

        {/* ================= TAB 3: NHẮC NỢ TỰ ĐỘNG (TELEGRAM) ================= */}
        <TabsContent value="reminders" className="space-y-5">
          <div>
            <h2 className="text-lg font-semibold">Cài đặt nhắc nợ tự động (Telegram)</h2>
            <p className="text-sm text-muted-foreground">
              Quản lý chế độ thông báo mặc định của nhóm và gửi tin nhắn kiểm tra format.
            </p>
          </div>

          {!telegramConfig?.chatId ? (
            <Card className="border-dashed">
              <CardContent className="p-8 text-center space-y-3">
                <Bell className="mx-auto h-8 w-8 text-muted-foreground/50" />
                <p className="font-medium">Chưa kết nối nhóm Telegram</p>
                <p className="text-sm text-muted-foreground max-w-md mx-auto">
                  Để hệ thống tự động gửi bill và nhắc nợ vào nhóm chat, vui lòng vào phần Cài đặt để thêm bot vào nhóm.
                </p>
                <Button asChild variant="outline">
                  <Link to={groupPath("admin/config#telegram")} className="flex items-center gap-1.5">
                    Đến trang Cài đặt Telegram
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              <Card>
                <CardHeader className="pb-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <CardTitle className="text-base font-semibold">
                        Nhóm: {telegramConfig.chatTitle || "Nhóm Telegram đã kết nối"}
                      </CardTitle>
                      <CardDescription>ID nhóm chat: {telegramConfig.chatId}</CardDescription>
                    </div>
                    <div className="flex items-center gap-2">
                      <Label htmlFor="tg-switch" className="text-xs font-medium">
                        Bật gửi thông báo
                      </Label>
                      <Switch
                        id="tg-switch"
                        checked={tgEnabled}
                        disabled={busy}
                        onCheckedChange={(checked) => {
                          setTgEnabled(checked);
                          setTgDirty(true);
                        }}
                      />
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-4">
                  <div className="space-y-2">
                    <Label className="text-sm font-medium">Chế độ nhắc nợ mặc định của nhóm</Label>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div
                        onClick={() => {
                          setTgEvents(["opened"]);
                          setTgDirty(true);
                        }}
                        className={`cursor-pointer rounded-lg border p-3.5 transition-all ${
                          !isFullReminder
                            ? "border-primary bg-primary/5 shadow-sm"
                            : "border-border/60 hover:border-border hover:bg-muted/30"
                        }`}
                      >
                        <div className="flex items-start justify-between">
                          <p className="font-medium text-sm">Chỉ gửi khi có Bill mới</p>
                          <span
                            className={`h-2.5 w-2.5 rounded-full ${
                              !isFullReminder ? "bg-primary" : "border"
                            }`}
                          />
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Gửi 1 tin nhắn khi lập khoản thu (kèm thống kê nợ cũ chưa trả). Không gửi tin nhắc lặp lại.
                        </p>
                      </div>

                      <div
                        onClick={() => {
                          setTgEvents(["opened", "due", "overdue"]);
                          setTgDirty(true);
                        }}
                        className={`cursor-pointer rounded-lg border p-3.5 transition-all ${
                          isFullReminder
                            ? "border-primary bg-primary/5 shadow-sm"
                            : "border-border/60 hover:border-border hover:bg-muted/30"
                        }`}
                      >
                        <div className="flex items-start justify-between">
                          <p className="font-medium text-sm">Nhắc nhở đầy đủ</p>
                          <span
                            className={`h-2.5 w-2.5 rounded-full ${
                              isFullReminder ? "bg-primary" : "border"
                            }`}
                          />
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Gửi khi có bill mới + Nhắc vào ngày đến hạn + Nhắc khi quá hạn 3 ngày nếu còn người chưa đóng.
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-lg bg-muted/40 p-3.5 text-xs text-muted-foreground space-y-1">
                    <p className="font-semibold text-foreground flex items-center gap-1.5">
                      <CheckCircle2 className="h-3.5 w-3.5 text-primary" />
                      Tùy biến riêng cho từng khoản thu:
                    </p>
                    <p>
                      Cài đặt ở trên là chế độ mặc định chung. Khi tạo hoặc chỉnh sửa từng khoản thu (định kỳ hoặc một lần), bạn luôn có thể chọn chế độ riêng (ví dụ: chỉ gửi 1 lần, nhắc đầy đủ, hoặc tắt hẳn thông báo) mà không bị phụ thuộc vào nhóm.
                    </p>
                  </div>

                  {/* Action Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        onClick={() => void handleSaveTelegram()}
                        disabled={busy || !tgDirty}
                      >
                        Lưu cài đặt nhắc nợ
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => void handleSendSampleBill()}
                        disabled={busy}
                        className="flex items-center gap-1.5"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Gửi mẫu bill thử vào Telegram
                      </Button>
                    </div>

                    <div className="text-xs text-muted-foreground">
                      {tgDirty ? (
                        <span className="font-medium text-amber-600">Có thay đổi chưa lưu</span>
                      ) : (
                        <span className="text-emerald-600 font-medium">Đã cập nhật mới nhất</span>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default Bills;
