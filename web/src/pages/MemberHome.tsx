import { useEffect, useRef, useState } from "react";
import { signOut } from "firebase/auth";
import { Link, useNavigate } from "react-router-dom";
import {
  Users,
  Wallet,
  Receipt,
  History,
  UserCircle,
  CreditCard,
  LogOut,
  Loader2,
  ExternalLink,
  Shield,
  ArrowUpRight,
  ArrowDownLeft,
  CheckCircle2,
  Pencil,
  Save,
  Camera,
  RotateCcw,
  Trash2,
  Sparkles,
  AtSign,
  Phone,
  Building2,
} from "lucide-react";
import { auth } from "@/lib/firebase";
import { apiRequest } from "@/lib/api";
import { getGroupEmoji, groupPath, SPORT_LABELS, type GroupSport } from "@/lib/groups";
import { accountErrorMessage, formatVnd, isStaffRole, isValidUsername } from "@/lib/account";
import { uploadAccountAvatar, uploadMemberAvatar } from "@/lib/avatar";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ThemeToggle } from "@/components/ThemeToggle";
import { MemberAvatar } from "@/components/MemberAvatar";
import { cn } from "@/lib/utils";

type MeAccount = {
  uid: string;
  username: string | null;
  email: string | null;
  hasRealEmail: boolean;
  displayName: string;
  avatarUrl: string | null;
  phone: string | null;
  role: "owner" | "user" | "member";
};

type MyGroup = {
  groupId: string;
  name: string;
  kind: "sports" | "shared_bills";
  sport: string | null;
  role: string;
  canManage: boolean;
  memberId: string | null;
  memberName: string | null;
  memberNickname: string | null;
  memberAvatarUrl: string | null;
  effectiveMemberAvatarUrl?: string | null;
};

type DebtItem = {
  id: string;
  groupId: string;
  groupName: string;
  matchId: string;
  amountVnd: number;
  dateIso: string | null;
  title: string | null;
};

type BillItem = {
  id: string;
  groupId: string;
  groupName: string;
  title: string;
  billingDate: string | null;
  amountVnd: number;
  state: string;
  paidByName: string | null;
  isPaidOnBehalf: boolean;
};

type HistoryItem = {
  id: string;
  source: "match" | "bill";
  groupId: string;
  groupName: string;
  memberName: string;
  title?: string;
  amountVnd: number;
  paidAt: string | null;
  method: string;
  orderCode: string | null;
  paidByName: string | null;
  direction: "self" | "paid_for_other" | "paid_for_me";
};

type PayoutForm = {
  bankBin: string;
  bankName: string;
  accountNumber: string;
  accountHolder: string;
  qrCodeUrl: string;
};

type TabKey = "groups" | "debts" | "history" | "profile";

function getRoleMeta(role?: MeAccount["role"]): { label: string; className: string } {
  if (role === "owner") {
    return {
      label: "Chủ nền tảng",
      className: "border-primary/40 bg-primary/15 text-primary",
    };
  }
  if (role === "user") {
    return {
      label: "Quản lý nhóm",
      className: "border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300",
    };
  }
  return {
    label: "Thành viên",
    className: "border-border bg-secondary/70 text-foreground/80",
  };
}

function formatBankNumberPreview(num: string): string {
  const clean = (num || "").replace(/\s+/g, "");
  if (!clean) return "•••• •••• ••••";
  return clean.replace(/(.{4})/g, "$1 ").trim();
}

const MemberHome = () => {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<TabKey>("groups");
  const [account, setAccount] = useState<MeAccount | null>(null);
  const [groups, setGroups] = useState<MyGroup[]>([]);
  const [debts, setDebts] = useState<{ totalPendingVnd: number; items: DebtItem[] }>({ totalPendingVnd: 0, items: [] });
  const [bills, setBills] = useState<{ totalUnpaidVnd: number; items: BillItem[] }>({ totalUnpaidVnd: 0, items: [] });
  const [history, setHistory] = useState<{
    summary: { selfTotalVnd: number; paidForOthersTotalVnd: number; paidForMeTotalVnd: number; count: number };
    items: HistoryItem[];
  }>({ summary: { selfTotalVnd: 0, paidForOthersTotalVnd: 0, paidForMeTotalVnd: 0, count: 0 }, items: [] });

  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [phone, setPhone] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);

  const [uploadingAccountAvatar, setUploadingAccountAvatar] = useState(false);
  const accountAvatarInputRef = useRef<HTMLInputElement | null>(null);

  const [uploadingMemberAvatarId, setUploadingMemberAvatarId] = useState<string | null>(null);
  const memberAvatarInputRef = useRef<HTMLInputElement | null>(null);
  const pendingMemberUploadRef = useRef<{ groupId: string; memberId: string } | null>(null);

  const [payout, setPayout] = useState<PayoutForm>({
    bankBin: "",
    bankName: "",
    accountNumber: "",
    accountHolder: "",
    qrCodeUrl: "",
  });
  const [savingPayout, setSavingPayout] = useState(false);

  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [memberNickname, setMemberNickname] = useState("");
  const [savingMember, setSavingMember] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [meRes, groupsRes, debtsRes, billsRes, historyRes, payoutRes] = await Promise.all([
        apiRequest("GET", "/me"),
        apiRequest("GET", "/me/groups"),
        apiRequest("GET", "/me/debts"),
        apiRequest("GET", "/me/bills"),
        apiRequest("GET", "/me/payment-history"),
        apiRequest("GET", "/me/payout"),
      ]);
      const me = meRes as MeAccount;
      setAccount(me);
      setDisplayName(me.displayName || "");
      setUsername(me.username || "");
      setPhone(me.phone || "");
      setGroups(groupsRes as MyGroup[]);
      setDebts(debtsRes as { totalPendingVnd: number; items: DebtItem[] });
      setBills(billsRes as { totalUnpaidVnd: number; items: BillItem[] });
      setHistory(historyRes as typeof history);
      setPayout({
        bankBin: (payoutRes as PayoutForm)?.bankBin || "",
        bankName: (payoutRes as PayoutForm)?.bankName || "",
        accountNumber: (payoutRes as PayoutForm)?.accountNumber || "",
        accountHolder: (payoutRes as PayoutForm)?.accountHolder || "",
        qrCodeUrl: (payoutRes as PayoutForm)?.qrCodeUrl || "",
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không tải được dữ liệu tài khoản",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const triggerAccountAvatarUpload = () => {
    if (uploadingAccountAvatar || !account) return;
    if (accountAvatarInputRef.current) {
      accountAvatarInputRef.current.value = "";
      accountAvatarInputRef.current.click();
    }
  };

  const handleAccountAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !account) return;

    setUploadingAccountAvatar(true);
    try {
      const nextUrl = await uploadAccountAvatar(account.uid, file);
      const res = (await apiRequest("PATCH", "/me", { avatarUrl: nextUrl })) as MeAccount;
      setAccount(res);
      setGroups((prev) =>
        prev.map((g) => ({
          ...g,
          effectiveMemberAvatarUrl: g.memberAvatarUrl || nextUrl,
        }))
      );
      toast({
        title: "Đã cập nhật ảnh tài khoản",
        description: "Các nhóm chưa đặt ảnh riêng sẽ tự dùng ảnh này.",
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Lỗi tải ảnh tài khoản",
        description: err instanceof Error ? accountErrorMessage(err.message) : "Không thể tải ảnh lên",
      });
    } finally {
      setUploadingAccountAvatar(false);
    }
  };

  const handleRemoveAccountAvatar = async () => {
    if (!account || uploadingAccountAvatar) return;
    setUploadingAccountAvatar(true);
    try {
      const res = (await apiRequest("PATCH", "/me", { avatarUrl: null })) as MeAccount;
      setAccount(res);
      setGroups((prev) =>
        prev.map((g) => ({
          ...g,
          effectiveMemberAvatarUrl: g.memberAvatarUrl || null,
        }))
      );
      toast({ title: "Đã gỡ ảnh đại diện tài khoản" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không gỡ được ảnh đại diện",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setUploadingAccountAvatar(false);
    }
  };

  const triggerMemberAvatarUpload = (groupId: string, memberId: string) => {
    if (uploadingMemberAvatarId) return;
    pendingMemberUploadRef.current = { groupId, memberId };
    if (memberAvatarInputRef.current) {
      memberAvatarInputRef.current.value = "";
      memberAvatarInputRef.current.click();
    }
  };

  const handleMemberAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const pending = pendingMemberUploadRef.current;
    pendingMemberUploadRef.current = null;
    if (!file || !pending) return;

    const { groupId, memberId } = pending;
    setUploadingMemberAvatarId(memberId);
    try {
      const nextUrl = await uploadMemberAvatar(groupId, memberId, file);
      await apiRequest("PATCH", `/me/members/${memberId}`, { avatarUrl: nextUrl });
      setGroups((prev) =>
        prev.map((g) =>
          g.memberId === memberId
            ? { ...g, memberAvatarUrl: nextUrl, effectiveMemberAvatarUrl: nextUrl }
            : g
        )
      );
      toast({ title: "Đã cập nhật ảnh riêng cho nhóm" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Lỗi tải ảnh nhóm",
        description: err instanceof Error ? accountErrorMessage(err.message) : "Không thể tải ảnh lên",
      });
    } finally {
      setUploadingMemberAvatarId(null);
    }
  };

  const handleResetMemberAvatar = async (memberId: string) => {
    if (uploadingMemberAvatarId) return;
    setUploadingMemberAvatarId(memberId);
    try {
      await apiRequest("PATCH", `/me/members/${memberId}`, { avatarUrl: null });
      setGroups((prev) =>
        prev.map((g) =>
          g.memberId === memberId
            ? { ...g, memberAvatarUrl: null, effectiveMemberAvatarUrl: account?.avatarUrl || null }
            : g
        )
      );
      toast({ title: "Đã chuyển về ảnh mặc định của tài khoản" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không đặt lại được ảnh",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setUploadingMemberAvatarId(null);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (username.trim() && !isValidUsername(username)) {
      toast({ variant: "destructive", title: accountErrorMessage("INVALID_USERNAME") });
      return;
    }
    setSavingProfile(true);
    try {
      const res = (await apiRequest("PATCH", "/me", {
        displayName: displayName.trim(),
        phone: phone.trim() || null,
        ...(username.trim() ? { username: username.trim().toLowerCase() } : {}),
      })) as MeAccount & { usernameChanged?: boolean; authEmailUpdated?: boolean };
      setAccount(res);
      toast({
        title: "Đã lưu thông tin tài khoản",
        description: res.usernameChanged && res.authEmailUpdated
          ? "Lần đăng nhập sau hãy dùng tên đăng nhập mới."
          : undefined,
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không lưu được thông tin",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSavePayout = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPayout(true);
    try {
      await apiRequest("PUT", "/me/payout", payout);
      toast({ title: "Đã lưu tài khoản nhận hoàn tiền" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không lưu được tài khoản ngân hàng",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setSavingPayout(false);
    }
  };

  const handleSaveMemberNickname = async (memberId: string) => {
    setSavingMember(true);
    try {
      await apiRequest("PATCH", `/me/members/${memberId}`, {
        nickname: memberNickname.trim(),
      });
      setGroups((prev) =>
        prev.map((g) =>
          g.memberId === memberId
            ? { ...g, memberNickname: memberNickname.trim() }
            : g
        )
      );
      setEditingMemberId(null);
      toast({ title: "Đã cập nhật biệt danh trong nhóm" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không cập nhật được hồ sơ nhóm",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setSavingMember(false);
    }
  };

  if (loading) {
    return (
      <main className="min-h-screen flex flex-col items-center justify-center gap-3 bg-gradient-surface">
        <div className="relative">
          <div className="h-12 w-12 rounded-2xl bg-primary/10 flex items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        </div>
        <p className="text-xs font-medium tracking-wide text-muted-foreground">Đang tải hồ sơ cá nhân…</p>
      </main>
    );
  }

  const roleMeta = getRoleMeta(account?.role);
  const totalDebtItems = debts.items.length + bills.items.filter((b) => b.state === "unpaid").length;

  return (
    <div className="min-h-screen bg-gradient-surface pb-12">
      {/* Shared hidden file pickers for instant click-to-upload */}
      <input
        ref={accountAvatarInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleAccountAvatarChange}
      />
      <input
        ref={memberAvatarInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleMemberAvatarChange}
      />

      {/* Minimal sticky top utility bar */}
      <header className="sticky top-0 z-30 border-b border-border/70 bg-background/80 backdrop-blur-xl">
        <div className="max-w-4xl mx-auto px-4 h-14 flex items-center justify-between gap-2">
          <Link to="/me" className="flex items-center gap-2.5 min-w-0 group">
            <div className="relative shrink-0">
              <MemberAvatar
                name={account?.displayName || "T"}
                avatarUrl={account?.avatarUrl || undefined}
                size="sm"
                funFallback={false}
                className="h-8 w-8 ring-1 ring-primary/30"
              />
              <img
                src="/pwa-192x192.png"
                alt="Bún Pay"
                className="h-3.5 w-3.5 rounded-full object-cover ring-1 ring-background absolute -bottom-0.5 -right-0.5"
              />
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-sm leading-tight truncate group-hover:text-primary transition-colors">
                {account?.displayName || "Tài khoản"}
              </p>
              <p className="text-[11px] text-muted-foreground leading-tight truncate">
                {account?.username ? `@${account.username}` : account?.email || "Bún Pay"}
              </p>
            </div>
          </Link>

          <div className="flex items-center gap-1.5">
            {isStaffRole(account?.role) && (
              <Button asChild size="sm" variant="outline" className="gap-1.5 h-8 px-2.5 sm:px-3">
                <Link to="/platform">
                  <Shield className="h-3.5 w-3.5 text-primary" />
                  <span className="hidden sm:inline">Quản lý nhóm</span>
                </Link>
              </Button>
            )}
            <ThemeToggle />
            <Button
              size="sm"
              variant="ghost"
              className="gap-1 h-8 px-2.5 text-muted-foreground hover:text-destructive"
              aria-label="Đăng xuất"
              onClick={async () => {
                await signOut(auth);
                navigate("/login", { replace: true });
              }}
            >
              <LogOut className="h-4 w-4" />
              <span className="hidden sm:inline">Đăng xuất</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 pt-5 space-y-5">
        {/* Club Member Pass Hero */}
        <section className="relative overflow-hidden rounded-2xl border border-border/80 bg-card shadow-[var(--shadow-card)]">
          {/* Atmospheric radial glow & fine dot texture */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-60 dark:opacity-50"
            style={{
              backgroundImage:
                "radial-gradient(640px 220px at 8% -10%, hsl(var(--primary) / 0.18), transparent 62%), radial-gradient(480px 200px at 96% 110%, hsl(var(--info) / 0.12), transparent 60%), radial-gradient(hsl(var(--border) / 0.55) 1px, transparent 1px)",
              backgroundSize: "100% 100%, 100% 100%, 18px 18px",
            }}
          />

          <div className="relative p-5 sm:p-6">
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-5">
              {/* Interactive Hero Account Avatar */}
              <div className="flex items-center gap-4 sm:block">
                <button
                  type="button"
                  onClick={triggerAccountAvatarUpload}
                  disabled={uploadingAccountAvatar}
                  aria-label="Đổi ảnh đại diện tài khoản"
                  className="group/hero relative shrink-0 rounded-full p-1 bg-gradient-to-br from-primary/60 via-primary/20 to-transparent focus:outline-none focus:ring-2 focus:ring-primary/60 transition-transform active:scale-95"
                >
                  <MemberAvatar
                    name={account?.displayName || "T"}
                    avatarUrl={account?.avatarUrl || undefined}
                    size="xl"
                    funFallback={false}
                    className="h-[76px] w-[76px] sm:h-[84px] sm:w-[84px] ring-2 ring-background shadow-md"
                  />
                  {/* Hover dim overlay */}
                  <span
                    className={cn(
                      "absolute inset-1 rounded-full bg-black/45 text-white flex items-center justify-center transition-opacity",
                      uploadingAccountAvatar
                        ? "opacity-100"
                        : "opacity-0 group-hover/hero:opacity-100"
                    )}
                  >
                    {uploadingAccountAvatar ? (
                      <Loader2 className="h-5 w-5 animate-spin" />
                    ) : (
                      <Camera className="h-5 w-5" />
                    )}
                  </span>
                  {/* Always-visible corner camera badge for mobile discovery */}
                  <span className="absolute bottom-0.5 right-0.5 h-7 w-7 rounded-full bg-primary text-primary-foreground border-2 border-card shadow-sm flex items-center justify-center">
                    {uploadingAccountAvatar ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Camera className="h-3.5 w-3.5" />
                    )}
                  </span>
                </button>

                {/* Mobile heading sits beside avatar */}
                <div className="min-w-0 sm:hidden space-y-1">
                  <Badge variant="outline" className={cn("text-[10px] font-semibold px-2 py-0", roleMeta.className)}>
                    {roleMeta.label}
                  </Badge>
                  <h1 className="text-xl font-bold tracking-tight truncate">
                    {account?.displayName || "Tài khoản"}
                  </h1>
                  <p className="text-xs text-muted-foreground truncate">
                    {account?.username ? `@${account.username}` : account?.email || ""}
                  </p>
                </div>
              </div>

              {/* Desktop identity & quick metadata */}
              <div className="flex-1 min-w-0 space-y-2">
                <div className="hidden sm:flex items-center gap-2.5 flex-wrap">
                  <h1 className="text-2xl font-bold tracking-tight truncate">
                    {account?.displayName || "Tài khoản"}
                  </h1>
                  <Badge variant="outline" className={cn("text-[11px] font-semibold px-2.5 py-0.5", roleMeta.className)}>
                    {roleMeta.label}
                  </Badge>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {account?.username && (
                    <span className="hidden sm:inline-flex items-center gap-1 font-medium text-foreground/80">
                      <AtSign className="h-3.5 w-3.5 text-primary/80" />
                      {account.username}
                    </span>
                  )}
                  {account?.hasRealEmail && account?.email && (
                    <span className="truncate">{account.email}</span>
                  )}
                  {account?.phone && (
                    <span className="inline-flex items-center gap-1">
                      <Phone className="h-3 w-3" />
                      {account.phone}
                    </span>
                  )}
                </div>

                <p className="text-[11px] text-muted-foreground/90 flex items-center gap-1.5">
                  <Sparkles className="h-3 w-3 text-primary shrink-0" />
                  <span>
                    Ảnh tài khoản tự làm ảnh mặc định cho các nhóm chưa có ảnh riêng.
                  </span>
                </p>
              </div>
            </div>

            {/* Integrated Ledger Strip */}
            <div className="mt-5 grid grid-cols-3 divide-x divide-border/70 rounded-xl border border-border/70 bg-background/60 backdrop-blur-sm overflow-hidden">
              <button
                type="button"
                onClick={() => setActiveTab("groups")}
                className="p-3 sm:p-3.5 text-left transition-colors hover:bg-muted/50 focus:outline-none"
              >
                <p className="text-[10px] sm:text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  Nhóm
                </p>
                <p className="text-lg sm:text-xl font-bold tabular-nums mt-0.5">
                  {groups.length}
                </p>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("debts")}
                className="p-3 sm:p-3.5 text-left transition-colors hover:bg-muted/50 focus:outline-none"
              >
                <p className="text-[10px] sm:text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  Thể thao
                </p>
                <p
                  className={cn(
                    "text-sm sm:text-xl font-bold tabular-nums mt-0.5 truncate",
                    debts.totalPendingVnd > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"
                  )}
                >
                  {formatVnd(debts.totalPendingVnd)}
                </p>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("debts")}
                className="p-3 sm:p-3.5 text-left transition-colors hover:bg-muted/50 focus:outline-none"
              >
                <p className="text-[10px] sm:text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  Chia bill
                </p>
                <p
                  className={cn(
                    "text-sm sm:text-xl font-bold tabular-nums mt-0.5 truncate",
                    bills.totalUnpaidVnd > 0 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400"
                  )}
                >
                  {formatVnd(bills.totalUnpaidVnd)}
                </p>
              </button>
            </div>
          </div>
        </section>

        {/* Segmented Navigation Tabs */}
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as TabKey)} className="space-y-4">
          <TabsList className="grid w-full grid-cols-4 h-auto p-1 rounded-xl bg-muted/70 border border-border/60">
            <TabsTrigger
              value="groups"
              className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 text-[11px] sm:text-sm py-2 rounded-lg data-[state=active]:shadow-sm"
            >
              <Users className="h-4 w-4" />
              <span>Nhóm</span>
            </TabsTrigger>
            <TabsTrigger
              value="debts"
              className="relative flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 text-[11px] sm:text-sm py-2 rounded-lg data-[state=active]:shadow-sm"
            >
              <Wallet className="h-4 w-4" />
              <span>Cần đóng</span>
              {totalDebtItems > 0 && (
                <span className="absolute top-1.5 right-2 sm:static sm:ml-0.5 inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-white text-[10px] font-bold tabular-nums">
                  {totalDebtItems}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="history"
              className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 text-[11px] sm:text-sm py-2 rounded-lg data-[state=active]:shadow-sm"
            >
              <History className="h-4 w-4" />
              <span>Lịch sử</span>
            </TabsTrigger>
            <TabsTrigger
              value="profile"
              className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-1.5 text-[11px] sm:text-sm py-2 rounded-lg data-[state=active]:shadow-sm"
            >
              <UserCircle className="h-4 w-4" />
              <span>Tài khoản</span>
            </TabsTrigger>
          </TabsList>

          {/* Groups Tab — with per-group custom avatar upload + fallback indicator */}
          <TabsContent value="groups" className="space-y-3 mt-0">
            {groups.length === 0 ? (
              <Card className="border-dashed">
                <CardContent className="p-10 text-center space-y-2">
                  <Users className="h-8 w-8 mx-auto text-muted-foreground/50" />
                  <p className="text-sm font-medium">Chưa tham gia nhóm nào</p>
                  <p className="text-xs text-muted-foreground max-w-xs mx-auto">
                    Hãy liên hệ quản lý nhóm để nhận link mời liên kết hồ sơ thành viên.
                  </p>
                </CardContent>
              </Card>
            ) : (
              groups.map((g) => {
                const isEditing = Boolean(g.memberId && editingMemberId === g.memberId);
                const isUploading = Boolean(g.memberId && uploadingMemberAvatarId === g.memberId);
                const hasCustomAvatar = Boolean(g.memberAvatarUrl);
                const effectiveAvatar = g.memberAvatarUrl || account?.avatarUrl || undefined;
                const sportLabel =
                  g.kind === "shared_bills"
                    ? "Chia bill"
                    : g.sport
                    ? SPORT_LABELS[g.sport as GroupSport] || "Thể thao"
                    : "Thể thao";

                return (
                  <Card
                    key={g.groupId}
                    className={cn(
                      "transition-all duration-200 border-border/80 hover:border-primary/35 hover:shadow-[var(--shadow-card)]",
                      isEditing && "border-primary/50 ring-1 ring-primary/20"
                    )}
                  >
                    <CardContent className="p-4 space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-3 min-w-0">
                          <div className="relative shrink-0">
                            <MemberAvatar
                              name={g.memberNickname || g.memberName || g.name}
                              avatarUrl={effectiveAvatar}
                              size="md"
                              funFallback={false}
                              className="h-12 w-12 ring-2 ring-border/70"
                            />
                            <span
                              title={sportLabel}
                              className="absolute -bottom-1 -right-1 h-5 w-5 rounded-full bg-card border border-border shadow-sm flex items-center justify-center text-[11px] leading-none"
                            >
                              {getGroupEmoji(g)}
                            </span>
                          </div>

                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <h3 className="font-semibold text-sm sm:text-base truncate">
                                {g.name}
                              </h3>
                              <Badge variant="outline" className="text-[10px] font-medium px-1.5 py-0">
                                {sportLabel}
                              </Badge>
                              {g.canManage && (
                                <Badge className="text-[10px] px-1.5 py-0">Quản lý</Badge>
                              )}
                            </div>

                            <div className="flex items-center gap-2 flex-wrap text-xs text-muted-foreground">
                              {g.memberName && (
                                <span className="truncate">
                                  Hồ sơ:{" "}
                                  <span className="text-foreground font-medium">
                                    {g.memberName}
                                  </span>
                                  {g.memberNickname ? ` (${g.memberNickname})` : ""}
                                </span>
                              )}
                              {g.memberId && (
                                <span
                                  className={cn(
                                    "inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-medium border",
                                    hasCustomAvatar
                                      ? "border-primary/30 bg-primary/10 text-primary"
                                      : "border-border bg-muted/60 text-muted-foreground"
                                  )}
                                >
                                  {hasCustomAvatar ? "Ảnh riêng" : "Theo TK"}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <Button asChild size="sm" variant="default" className="gap-1 h-8">
                            <Link to={groupPath(g.groupId, "public")}>
                              <ExternalLink className="h-3.5 w-3.5" />
                              Vào nhóm
                            </Link>
                          </Button>
                          {g.canManage && (
                            <Button asChild size="sm" variant="outline" className="h-8">
                              <Link to={groupPath(g.groupId, "admin")}>Quản trị</Link>
                            </Button>
                          )}
                          {g.memberId && (
                            <Button
                              size="sm"
                              variant={isEditing ? "secondary" : "ghost"}
                              className="gap-1 h-8"
                              onClick={() => {
                                setEditingMemberId(isEditing ? null : g.memberId);
                                setMemberNickname(g.memberNickname || "");
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span>{isEditing ? "Đóng" : "Sửa hồ sơ"}</span>
                            </Button>
                          )}
                        </div>
                      </div>

                      {g.memberId && isEditing && (
                        <div className="border-t border-border/70 pt-4 mt-1 flex flex-col sm:flex-row gap-4 sm:items-center">
                          {/* Group-specific avatar uploader */}
                          <div className="flex items-center gap-3.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => triggerMemberAvatarUpload(g.groupId, g.memberId!)}
                              disabled={isUploading}
                              aria-label="Đổi ảnh đại diện riêng cho nhóm"
                              className="group/mavatar relative shrink-0 rounded-full focus:outline-none focus:ring-2 focus:ring-primary/60"
                            >
                              <MemberAvatar
                                name={g.memberNickname || g.memberName || g.name}
                                avatarUrl={effectiveAvatar}
                                size="lg"
                                funFallback={false}
                                className="h-14 w-14 ring-2 ring-primary/30"
                              />
                              <span
                                className={cn(
                                  "absolute inset-0 rounded-full bg-black/45 text-white flex items-center justify-center transition-opacity",
                                  isUploading
                                    ? "opacity-100"
                                    : "opacity-0 group-hover/mavatar:opacity-100"
                                )}
                              >
                                {isUploading ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : (
                                  <Camera className="h-4 w-4" />
                                )}
                              </span>
                            </button>

                            <div className="space-y-1.5">
                              <p className="text-xs font-medium">
                                Ảnh riêng cho {sportLabel.toLowerCase()}
                              </p>
                              <div className="flex flex-wrap gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-xs gap-1"
                                  disabled={isUploading}
                                  onClick={() => triggerMemberAvatarUpload(g.groupId, g.memberId!)}
                                >
                                  {isUploading ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Camera className="h-3 w-3" />
                                  )}
                                  {hasCustomAvatar ? "Đổi ảnh" : "Tải ảnh lên"}
                                </Button>
                                {hasCustomAvatar && (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 text-xs gap-1 text-muted-foreground hover:text-foreground"
                                    disabled={isUploading}
                                    onClick={() => handleResetMemberAvatar(g.memberId!)}
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                    Dùng ảnh TK
                                  </Button>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Nickname input + actions */}
                          <div className="flex-1 flex flex-col sm:flex-row sm:items-end gap-2.5">
                            <div className="flex-1 space-y-1.5">
                              <Label className="text-xs">Biệt danh riêng trong nhóm</Label>
                              <Input
                                value={memberNickname}
                                onChange={(e) => setMemberNickname(e.target.value)}
                                placeholder="Để trống để dùng tên tài khoản"
                                className="h-9"
                              />
                            </div>
                            <div className="flex justify-end gap-2 shrink-0">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-9"
                                onClick={() => setEditingMemberId(null)}
                              >
                                Hủy
                              </Button>
                              <Button
                                size="sm"
                                className="h-9 gap-1"
                                disabled={savingMember}
                                onClick={() => handleSaveMemberNickname(g.memberId!)}
                              >
                                <Save className="h-3.5 w-3.5" />
                                {savingMember ? "Đang lưu…" : "Lưu"}
                              </Button>
                            </div>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })
            )}
          </TabsContent>

          {/* Debts Tab */}
          <TabsContent value="debts" className="space-y-4 mt-0">
            <Card className="border-border/80">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <span className="h-8 w-8 rounded-lg bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                      <Wallet className="h-4 w-4" />
                    </span>
                    Thể thao chưa thanh toán
                  </CardTitle>
                  <span className="text-sm font-bold tabular-nums text-amber-600 dark:text-amber-400">
                    {formatVnd(debts.totalPendingVnd)}
                  </span>
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                {debts.items.length === 0 ? (
                  <div className="flex items-center gap-2.5 rounded-xl border border-dashed border-emerald-500/30 bg-emerald-500/5 p-4 text-sm text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>Không có khoản nợ thể thao nào. Tuyệt vời!</span>
                  </div>
                ) : (
                  debts.items.map((d) => (
                    <div
                      key={d.id}
                      className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 p-3.5 rounded-xl border border-border/70 bg-background/50 hover:border-amber-500/35 transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">
                          {d.groupName}
                          {d.title ? ` • ${d.title}` : ""}
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {d.dateIso ? new Date(d.dateIso).toLocaleDateString("vi-VN") : "Chưa có ngày"}
                        </p>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="font-bold text-sm tabular-nums text-amber-600 dark:text-amber-400">
                          {formatVnd(d.amountVnd)}
                        </span>
                        <Button asChild size="sm" variant="outline" className="h-8">
                          <Link to={groupPath(d.groupId, "public/pay")}>Đóng tiền</Link>
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card className="border-border/80">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <span className="h-8 w-8 rounded-lg bg-primary/12 text-primary flex items-center justify-center">
                      <Receipt className="h-4 w-4" />
                    </span>
                    Hoá đơn chia tiền (của bạn)
                  </CardTitle>
                  <span className="text-sm font-bold tabular-nums text-amber-600 dark:text-amber-400">
                    {formatVnd(bills.totalUnpaidVnd)}
                  </span>
                </div>
              </CardHeader>
              <CardContent className="space-y-2">
                {bills.items.length === 0 ? (
                  <div className="flex items-center gap-2.5 rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
                    <Receipt className="h-4 w-4 shrink-0 opacity-60" />
                    <span>Chưa có khoản chia bill nào.</span>
                  </div>
                ) : (
                  bills.items.map((b) => (
                    <div
                      key={b.id}
                      className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 p-3.5 rounded-xl border border-border/70 bg-background/50"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold truncate">{b.title}</p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {b.groupName}
                          {b.billingDate ? ` • ${b.billingDate}` : ""}
                        </p>
                        {b.isPaidOnBehalf && (
                          <Badge variant="secondary" className="text-[10px] mt-1.5">
                            Được {b.paidByName || "thành viên khác"} trả hộ
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="font-bold text-sm tabular-nums">{formatVnd(b.amountVnd)}</span>
                        {b.state === "unpaid" ? (
                          <Button asChild size="sm" variant="outline" className="h-8">
                            <Link to={groupPath(b.groupId, "public")}>Đóng</Link>
                          </Button>
                        ) : (
                          <Badge
                            variant="outline"
                            className="text-emerald-600 dark:text-emerald-400 border-emerald-500/30 bg-emerald-500/10 gap-1"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            Đã đóng
                          </Badge>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* History Tab */}
          <TabsContent value="history" className="space-y-4 mt-0">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Card className="border-border/80 border-t-2 border-t-foreground/30">
                <CardContent className="p-4">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Tự thanh toán
                  </p>
                  <p className="text-xl font-bold tabular-nums mt-1">
                    {formatVnd(history.summary.selfTotalVnd)}
                  </p>
                </CardContent>
              </Card>
              <Card className="border-border/80 border-t-2 border-t-sky-500">
                <CardContent className="p-4">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Trả hộ người khác
                  </p>
                  <p className="text-xl font-bold tabular-nums mt-1 text-sky-600 dark:text-sky-400">
                    {formatVnd(history.summary.paidForOthersTotalVnd)}
                  </p>
                </CardContent>
              </Card>
              <Card className="border-border/80 border-t-2 border-t-emerald-500">
                <CardContent className="p-4">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Được trả hộ
                  </p>
                  <p className="text-xl font-bold tabular-nums mt-1 text-emerald-600 dark:text-emerald-400">
                    {formatVnd(history.summary.paidForMeTotalVnd)}
                  </p>
                </CardContent>
              </Card>
            </div>

            <Card className="border-border/80">
              <CardContent className="p-4 space-y-2">
                {history.items.length === 0 ? (
                  <div className="text-center py-8 space-y-1.5 text-muted-foreground">
                    <History className="h-7 w-7 mx-auto opacity-50" />
                    <p className="text-sm">Chưa có lịch sử thanh toán.</p>
                  </div>
                ) : (
                  history.items.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-3 p-3.5 rounded-xl border border-border/70 bg-background/50"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <span
                          className={cn(
                            "mt-0.5 h-8 w-8 rounded-lg shrink-0 flex items-center justify-center",
                            item.direction === "paid_for_other"
                              ? "bg-sky-500/12 text-sky-600 dark:text-sky-400"
                              : item.direction === "paid_for_me"
                              ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                              : "bg-muted text-muted-foreground"
                          )}
                        >
                          {item.direction === "paid_for_other" ? (
                            <ArrowUpRight className="h-4 w-4" />
                          ) : item.direction === "paid_for_me" ? (
                            <ArrowDownLeft className="h-4 w-4" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4" />
                          )}
                        </span>
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-semibold truncate">
                              {item.groupName}
                              {item.title ? ` • ${item.title}` : ""}
                            </span>
                            {item.direction === "paid_for_other" && (
                              <Badge
                                variant="outline"
                                className="text-[10px] border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                              >
                                Trả hộ: {item.memberName || "nhóm"}
                              </Badge>
                            )}
                            {item.direction === "paid_for_me" && (
                              <Badge
                                variant="outline"
                                className="text-[10px] border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                              >
                                Được {item.paidByName || "người khác"} trả hộ
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {item.paidAt ? new Date(item.paidAt).toLocaleString("vi-VN") : ""} • {item.method}
                            {item.orderCode ? ` • #${item.orderCode}` : ""}
                          </p>
                        </div>
                      </div>
                      <span className="font-bold text-sm tabular-nums shrink-0">
                        {formatVnd(item.amountVnd)}
                      </span>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>

          {/* Profile & Payout Tab */}
          <TabsContent value="profile" className="space-y-4 mt-0">
            <Card className="border-border/80">
              <CardHeader className="pb-4">
                <CardTitle className="text-base">Thông tin tài khoản</CardTitle>
                <CardDescription>
                  Ảnh đại diện tài khoản tự làm ảnh mặc định cho các nhóm chưa đặt ảnh riêng.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                {/* Account Avatar Uploader Row */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-border/70 bg-muted/35 p-4">
                  <div className="flex items-center gap-4 min-w-0">
                    <button
                      type="button"
                      onClick={triggerAccountAvatarUpload}
                      disabled={uploadingAccountAvatar}
                      aria-label="Chọn ảnh đại diện tài khoản"
                      className="group/acc relative shrink-0 rounded-full focus:outline-none focus:ring-2 focus:ring-primary/60"
                    >
                      <MemberAvatar
                        name={account?.displayName || "T"}
                        avatarUrl={account?.avatarUrl || undefined}
                        size="xl"
                        funFallback={false}
                        className="h-16 w-16 ring-2 ring-primary/35 shadow-sm"
                      />
                      <span
                        className={cn(
                          "absolute inset-0 rounded-full bg-black/45 text-white flex items-center justify-center transition-opacity",
                          uploadingAccountAvatar
                            ? "opacity-100"
                            : "opacity-0 group-hover/acc:opacity-100"
                        )}
                      >
                        {uploadingAccountAvatar ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Camera className="h-4 w-4" />
                        )}
                      </span>
                    </button>
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm font-semibold">Ảnh đại diện tài khoản</p>
                      <p className="text-xs text-muted-foreground">
                        Tự động cắt vuông 256×256 WebP · lưu siêu nhẹ trên hệ thống.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={uploadingAccountAvatar}
                      onClick={triggerAccountAvatarUpload}
                      className="gap-1.5"
                    >
                      {uploadingAccountAvatar ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Camera className="h-3.5 w-3.5" />
                      )}
                      {account?.avatarUrl ? "Đổi ảnh" : "Chọn ảnh"}
                    </Button>
                    {account?.avatarUrl && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={uploadingAccountAvatar}
                        onClick={handleRemoveAccountAvatar}
                        className="gap-1.5 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Gỡ ảnh
                      </Button>
                    )}
                  </div>
                </div>

                <form onSubmit={handleSaveProfile} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="me-username">Tên đăng nhập (username)</Label>
                      <Input
                        id="me-username"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        autoCapitalize="none"
                        autoCorrect="off"
                        placeholder="vd: thiennho"
                      />
                      {account?.hasRealEmail && (
                        <p className="text-[11px] text-muted-foreground">
                          Tài khoản quản trị tiếp tục đăng nhập bằng email {account.email}.
                        </p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="me-display-name">Tên hiển thị</Label>
                      <Input
                        id="me-display-name"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        required
                      />
                    </div>
                    <div className="space-y-2 sm:col-span-2">
                      <Label htmlFor="me-phone">Số điện thoại</Label>
                      <Input
                        id="me-phone"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        placeholder="Tùy chọn"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border/70">
                    <p className="text-xs text-muted-foreground">
                      Muốn đổi hoặc đặt lại mật khẩu? Vui lòng liên hệ quản lý nhóm.
                    </p>
                    <Button type="submit" disabled={savingProfile} className="gap-1.5">
                      <Save className="h-4 w-4" />
                      {savingProfile ? "Đang lưu…" : "Lưu tài khoản"}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>

            {/* Payout Card with tactile bank card preview */}
            <Card className="border-border/80">
              <CardHeader className="pb-4">
                <CardTitle className="text-base flex items-center gap-2">
                  <CreditCard className="h-4 w-4 text-primary" />
                  Tài khoản nhận hoàn tiền (Payout)
                </CardTitle>
                <CardDescription>
                  Dùng khi bạn ứng tiền sân hoặc thanh toán hoá đơn trước cho nhóm.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                {/* Live Bank Card Visual */}
                <div className="relative overflow-hidden rounded-2xl p-5 text-white shadow-md bg-gradient-to-br from-slate-900 via-slate-800 to-rose-950 border border-white/10">
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute -top-12 -right-10 h-40 w-40 rounded-full bg-primary/30 blur-2xl"
                  />
                  <div className="relative flex items-start justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <span className="h-8 w-8 rounded-lg bg-white/10 border border-white/15 flex items-center justify-center">
                        <Building2 className="h-4 w-4 text-white/90" />
                      </span>
                      <div>
                        <p className="text-xs text-white/60 uppercase tracking-wider leading-none">
                          Ngân hàng
                        </p>
                        <p className="font-semibold text-sm mt-1">
                          {payout.bankName || "Chưa thiết lập"}
                        </p>
                      </div>
                    </div>
                    {payout.bankBin && (
                      <span className="font-mono text-[11px] px-2 py-0.5 rounded-md bg-white/10 border border-white/15 text-white/85">
                        BIN {payout.bankBin}
                      </span>
                    )}
                  </div>

                  <p className="relative font-mono text-lg sm:text-xl tracking-[0.14em] tabular-nums mt-6 text-white/95">
                    {formatBankNumberPreview(payout.accountNumber)}
                  </p>

                  <div className="relative mt-4 flex items-end justify-between gap-2">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-white/55">
                        Chủ tài khoản
                      </p>
                      <p className="text-sm font-semibold tracking-wide uppercase mt-0.5">
                        {payout.accountHolder || "TEN CHU TAI KHOAN"}
                      </p>
                    </div>
                    <CreditCard className="h-5 w-5 text-white/40" />
                  </div>
                </div>

                <form onSubmit={handleSavePayout} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="payout-bank">Tên ngân hàng</Label>
                      <Input
                        id="payout-bank"
                        value={payout.bankName}
                        onChange={(e) => setPayout((p) => ({ ...p, bankName: e.target.value }))}
                        placeholder="vd: Techcombank, Vietcombank"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="payout-bin">Mã BIN ngân hàng</Label>
                      <Input
                        id="payout-bin"
                        value={payout.bankBin}
                        onChange={(e) => setPayout((p) => ({ ...p, bankBin: e.target.value }))}
                        placeholder="vd: 970407"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="payout-number">Số tài khoản</Label>
                      <Input
                        id="payout-number"
                        value={payout.accountNumber}
                        onChange={(e) => setPayout((p) => ({ ...p, accountNumber: e.target.value }))}
                        className="font-mono tabular-nums"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="payout-holder">Tên chủ tài khoản</Label>
                      <Input
                        id="payout-holder"
                        value={payout.accountHolder}
                        onChange={(e) =>
                          setPayout((p) => ({ ...p, accountHolder: e.target.value.toUpperCase() }))
                        }
                      />
                    </div>
                  </div>
                  <div className="flex justify-end pt-2 border-t border-border/70">
                    <Button type="submit" disabled={savingPayout} className="gap-1.5">
                      <Save className="h-4 w-4" />
                      {savingPayout ? "Đang lưu…" : "Lưu tài khoản ngân hàng"}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
};

export default MemberHome;
