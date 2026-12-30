import { useEffect, useState } from "react";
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
} from "lucide-react";
import { auth } from "@/lib/firebase";
import { apiRequest } from "@/lib/api";
import { groupPath } from "@/lib/groups";
import { accountErrorMessage, formatVnd, isStaffRole, isValidUsername } from "@/lib/account";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ThemeToggle } from "@/components/ThemeToggle";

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

const MemberHome = () => {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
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
  const [avatarUrl, setAvatarUrl] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);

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
  const [memberAvatar, setMemberAvatar] = useState("");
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
      setAvatarUrl(me.avatarUrl || "");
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
        avatarUrl: avatarUrl.trim() || null,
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

  const handleSaveMemberProfile = async (memberId: string) => {
    setSavingMember(true);
    try {
      await apiRequest("PATCH", `/me/members/${memberId}`, {
        nickname: memberNickname.trim(),
        avatarUrl: memberAvatar.trim() || null,
      });
      setGroups((prev) =>
        prev.map((g) =>
          g.memberId === memberId
            ? { ...g, memberNickname: memberNickname.trim(), memberAvatarUrl: memberAvatar.trim() || null }
            : g
        )
      );
      setEditingMemberId(null);
      toast({ title: "Đã cập nhật hồ sơ nhóm" });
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
      <main className="min-h-screen flex items-center justify-center bg-gradient-surface">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-surface">
      <header className="sticky top-0 z-30 border-b bg-background/80 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-4 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <img src="/pwa-192x192.png" alt="Bún Pay" className="h-8 w-8 rounded-lg object-cover" />
            <div className="min-w-0">
              <p className="font-semibold text-sm truncate">{account?.displayName || "Tài khoản"}</p>
              <p className="text-[11px] text-muted-foreground truncate">
                {account?.username ? `@${account.username}` : account?.email || ""}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {isStaffRole(account?.role) && (
              <Button asChild size="sm" variant="outline" className="gap-1.5">
                <Link to="/platform">
                  <Shield className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Quản lý nhóm</span>
                </Link>
              </Button>
            )}
            <ThemeToggle />
            <Button
              size="sm"
              variant="ghost"
              className="gap-1 text-muted-foreground"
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

      <main className="max-w-4xl mx-auto px-4 py-6 space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">Nhóm tham gia</p>
              <p className="text-2xl font-bold mt-1">{groups.length}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">Cần đóng (thể thao)</p>
              <p className="text-2xl font-bold mt-1 text-amber-600">{formatVnd(debts.totalPendingVnd)}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground">Cần đóng (chia bill)</p>
              <p className="text-2xl font-bold mt-1 text-amber-600">{formatVnd(bills.totalUnpaidVnd)}</p>
            </CardContent>
          </Card>
        </div>

        <Tabs defaultValue="groups" className="space-y-4">
          <TabsList className="grid w-full grid-cols-4 h-auto">
            <TabsTrigger value="groups" className="gap-1.5 text-xs sm:text-sm py-2">
              <Users className="h-4 w-4" />
              <span className="hidden sm:inline">Nhóm</span>
            </TabsTrigger>
            <TabsTrigger value="debts" className="gap-1.5 text-xs sm:text-sm py-2">
              <Wallet className="h-4 w-4" />
              <span className="hidden sm:inline">Cần đóng</span>
            </TabsTrigger>
            <TabsTrigger value="history" className="gap-1.5 text-xs sm:text-sm py-2">
              <History className="h-4 w-4" />
              <span className="hidden sm:inline">Lịch sử</span>
            </TabsTrigger>
            <TabsTrigger value="profile" className="gap-1.5 text-xs sm:text-sm py-2">
              <UserCircle className="h-4 w-4" />
              <span className="hidden sm:inline">Tài khoản</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="groups" className="space-y-3">
            {groups.length === 0 ? (
              <Card>
                <CardContent className="p-6 text-center text-sm text-muted-foreground">
                  Bạn chưa được liên kết với nhóm nào. Hãy liên hệ quản lý nhóm để nhận link mời.
                </CardContent>
              </Card>
            ) : (
              groups.map((g) => (
                <Card key={g.groupId}>
                  <CardContent className="p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-semibold">{g.name}</h3>
                          <Badge variant="outline" className="text-[11px]">
                            {g.kind === "shared_bills" ? "Chia bill" : "Thể thao"}
                          </Badge>
                          {g.canManage && <Badge className="text-[11px]">Quản lý</Badge>}
                        </div>
                        {g.memberName && (
                          <p className="text-xs text-muted-foreground mt-1">
                            Hồ sơ: <span className="text-foreground font-medium">{g.memberName}</span>
                            {g.memberNickname ? ` (${g.memberNickname})` : ""}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <Button asChild size="sm" variant="default" className="gap-1">
                          <Link to={groupPath(g.groupId, "public")}>
                            <ExternalLink className="h-3.5 w-3.5" />
                            Vào nhóm
                          </Link>
                        </Button>
                        {g.canManage && (
                          <Button asChild size="sm" variant="outline">
                            <Link to={groupPath(g.groupId, "admin")}>Quản trị</Link>
                          </Button>
                        )}
                        {g.memberId && (
                          <Button
                            size="sm"
                            variant="ghost"
                            className="gap-1"
                            onClick={() => {
                              setEditingMemberId(editingMemberId === g.memberId ? null : g.memberId);
                              setMemberNickname(g.memberNickname || "");
                              setMemberAvatar(g.memberAvatarUrl || "");
                            }}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Sửa hồ sơ
                          </Button>
                        )}
                      </div>
                    </div>

                    {g.memberId && editingMemberId === g.memberId && (
                      <div className="border-t pt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <Label className="text-xs">Biệt danh riêng trong nhóm</Label>
                          <Input
                            value={memberNickname}
                            onChange={(e) => setMemberNickname(e.target.value)}
                            placeholder="Để trống để dùng tên tài khoản"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label className="text-xs">URL ảnh đại diện riêng</Label>
                          <Input
                            value={memberAvatar}
                            onChange={(e) => setMemberAvatar(e.target.value)}
                            placeholder="https://..."
                          />
                        </div>
                        <div className="sm:col-span-2 flex justify-end gap-2">
                          <Button size="sm" variant="outline" onClick={() => setEditingMemberId(null)}>Hủy</Button>
                          <Button size="sm" disabled={savingMember} onClick={() => handleSaveMemberProfile(g.memberId!)} className="gap-1">
                            <Save className="h-3.5 w-3.5" />
                            Lưu
                          </Button>
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              ))
            )}
          </TabsContent>

          <TabsContent value="debts" className="space-y-4">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <Wallet className="h-4 w-4 text-primary" />
                  Thể thao chưa thanh toán
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {debts.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Không có khoản nợ thể thao nào.</p>
                ) : (
                  debts.items.map((d) => (
                    <div key={d.id} className="flex items-center justify-between gap-2 p-3 rounded-lg border">
                      <div>
                        <p className="text-sm font-medium">{d.groupName}{d.title ? ` • ${d.title}` : ""}</p>
                        <p className="text-xs text-muted-foreground">{d.dateIso ? new Date(d.dateIso).toLocaleDateString("vi-VN") : ""}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-sm text-amber-600">{formatVnd(d.amountVnd)}</span>
                        <Button asChild size="sm" variant="outline">
                          <Link to={groupPath(d.groupId, "public/pay")}>Đóng tiền</Link>
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <Receipt className="h-4 w-4 text-primary" />
                  Hoá đơn chia tiền (của bạn)
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {bills.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Chưa có khoản chia bill nào.</p>
                ) : (
                  bills.items.map((b) => (
                    <div key={b.id} className="flex items-center justify-between gap-2 p-3 rounded-lg border">
                      <div>
                        <p className="text-sm font-medium">{b.title}</p>
                        <p className="text-xs text-muted-foreground">{b.groupName}{b.billingDate ? ` • ${b.billingDate}` : ""}</p>
                        {b.isPaidOnBehalf && (
                          <Badge variant="secondary" className="text-[11px] mt-1">
                            Được {b.paidByName || "thành viên khác"} trả hộ
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-sm">{formatVnd(b.amountVnd)}</span>
                        {b.state === "unpaid" ? (
                          <Button asChild size="sm" variant="outline">
                            <Link to={groupPath(b.groupId, "public")}>Đóng</Link>
                          </Button>
                        ) : (
                          <Badge variant="outline" className="text-emerald-600 border-emerald-200 gap-1">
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

          <TabsContent value="history" className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Card>
                <CardContent className="p-3">
                  <p className="text-xs text-muted-foreground">Tự thanh toán</p>
                  <p className="text-lg font-semibold">{formatVnd(history.summary.selfTotalVnd)}</p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-3">
                  <p className="text-xs text-muted-foreground">Đã trả hộ người khác</p>
                  <p className="text-lg font-semibold text-blue-600">{formatVnd(history.summary.paidForOthersTotalVnd)}</p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="p-3">
                  <p className="text-xs text-muted-foreground">Được người khác trả hộ</p>
                  <p className="text-lg font-semibold text-emerald-600">{formatVnd(history.summary.paidForMeTotalVnd)}</p>
                </CardContent>
              </Card>
            </div>
            <Card>
              <CardContent className="p-4 space-y-2">
                {history.items.length === 0 ? (
                  <p className="text-sm text-muted-foreground text-center py-4">Chưa có lịch sử thanh toán.</p>
                ) : (
                  history.items.map((item) => (
                    <div key={item.id} className="flex items-start justify-between gap-3 p-3 rounded-lg border">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium">{item.groupName}{item.title ? ` • ${item.title}` : ""}</span>
                          {item.direction === "paid_for_other" && (
                            <Badge variant="secondary" className="text-[11px] gap-1 text-blue-700">
                              <ArrowUpRight className="h-3 w-3" />
                              Trả hộ: {item.memberName || "nhóm"}
                            </Badge>
                          )}
                          {item.direction === "paid_for_me" && (
                            <Badge variant="secondary" className="text-[11px] gap-1 text-emerald-700">
                              <ArrowDownLeft className="h-3 w-3" />
                              Được {item.paidByName || "người khác"} trả hộ
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {item.paidAt ? new Date(item.paidAt).toLocaleString("vi-VN") : ""} • {item.method}
                          {item.orderCode ? ` • #${item.orderCode}` : ""}
                        </p>
                      </div>
                      <span className="font-semibold text-sm shrink-0">{formatVnd(item.amountVnd)}</span>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="profile" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Thông tin tài khoản</CardTitle>
                <CardDescription>
                  Tên hiển thị và ảnh mặc định được dùng ở các nhóm nếu bạn không đặt riêng.
                </CardDescription>
              </CardHeader>
              <CardContent>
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
                    <div className="space-y-2">
                      <Label htmlFor="me-phone">Số điện thoại</Label>
                      <Input id="me-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Tùy chọn" />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="me-avatar">URL ảnh đại diện</Label>
                      <Input id="me-avatar" value={avatarUrl} onChange={(e) => setAvatarUrl(e.target.value)} placeholder="https://..." />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t">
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

            <Card>
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <CreditCard className="h-4 w-4 text-primary" />
                  Tài khoản nhận hoàn tiền (Payout)
                </CardTitle>
                <CardDescription>
                  Dùng khi bạn ứng tiền sân hoặc thanh toán hoá đơn trước cho nhóm.
                </CardDescription>
              </CardHeader>
              <CardContent>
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
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="payout-holder">Tên chủ tài khoản</Label>
                      <Input
                        id="payout-holder"
                        value={payout.accountHolder}
                        onChange={(e) => setPayout((p) => ({ ...p, accountHolder: e.target.value.toUpperCase() }))}
                      />
                    </div>
                  </div>
                  <div className="flex justify-end">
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
