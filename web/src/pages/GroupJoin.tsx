import { useEffect, useMemo, useState } from "react";
import { signInWithEmailAndPassword, signOut } from "firebase/auth";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Link2, UserPlus, Loader2, CheckCircle2, AlertCircle, Search, Check } from "lucide-react";
import { auth } from "@/lib/firebase";
import { apiRequest } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import { usePlatformAccount } from "@/hooks/usePlatformAccount";
import { groupPath } from "@/lib/groups";
import { accountErrorMessage, isValidUsername, toLoginEmail } from "@/lib/account";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";

type UnlinkedMember = {
  id: string;
  name: string;
  nickname?: string;
  suggestedUsername: string;
};

type GroupJoinInfo = {
  groupId: string;
  groupName: string;
  groupKind: string;
  expiresAt: number;
  unlinkedMembers: UnlinkedMember[];
};

const GroupJoin = () => {
  const { token = "" } = useParams();
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { account, loading: accLoading } = usePlatformAccount();

  const [info, setInfo] = useState<GroupJoinInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [searchQ, setSearchQ] = useState("");
  const [selectedMemberId, setSelectedMemberId] = useState<string>("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const loadInfo = () => {
    setLoading(true);
    setLoadError(null);
    apiRequest("GET", `/join/${encodeURIComponent(token)}`)
      .then((data) => {
        setInfo(data as GroupJoinInfo);
      })
      .catch((err) => {
        setLoadError(err instanceof Error ? accountErrorMessage(err.message) : "Link tham gia không hợp lệ.");
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadInfo();
  }, [token]);

  const filteredMembers = useMemo(() => {
    if (!info) return [];
    const q = searchQ.trim().toLowerCase();
    if (!q) return info.unlinkedMembers;
    return info.unlinkedMembers.filter(
      (m) => m.name.toLowerCase().includes(q) || (m.nickname || "").toLowerCase().includes(q)
    );
  }, [info, searchQ]);

  const selectedMember = useMemo(
    () => info?.unlinkedMembers.find((m) => m.id === selectedMemberId) || null,
    [info, selectedMemberId]
  );

  const handleSelectMember = (m: UnlinkedMember) => {
    setSelectedMemberId(m.id);
    setUsername(m.suggestedUsername || "");
  };

  const handleLinkCurrent = async () => {
    if (!info || !selectedMember) return;
    setBusy(true);
    try {
      await apiRequest("POST", `/join/${encodeURIComponent(token)}/accept`, {
        memberId: selectedMember.id,
        mode: "link",
      });
      toast({
        title: "Liên kết thành công!",
        description: `Bạn đã gắn tài khoản với ${selectedMember.name} (${info.groupName}).`,
      });
      navigate(groupPath(info.groupId, "public"), { replace: true });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không thể liên kết",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
      loadInfo();
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!info || !selectedMember) {
      toast({ variant: "destructive", title: "Vui lòng chọn tên của bạn trong danh sách" });
      return;
    }
    if (!isValidUsername(username)) {
      toast({ variant: "destructive", title: accountErrorMessage("INVALID_USERNAME") });
      return;
    }
    if (password.length < 8) {
      toast({ variant: "destructive", title: accountErrorMessage("INVALID_PASSWORD") });
      return;
    }
    if (password !== confirmPassword) {
      toast({ variant: "destructive", title: "Mật khẩu nhập lại không khớp" });
      return;
    }
    setBusy(true);
    try {
      const res = (await apiRequest("POST", `/join/${encodeURIComponent(token)}/accept`, {
        memberId: selectedMember.id,
        mode: "create",
        username,
        password,
        displayName: selectedMember.name,
      })) as { username: string };
      await signInWithEmailAndPassword(auth, toLoginEmail(res.username), password);
      toast({ title: "Kích hoạt tài khoản thành công!" });
      navigate("/me", { replace: true });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không thể tạo tài khoản",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
      if (err instanceof Error && err.message === "MEMBER_ALREADY_LINKED") {
        setSelectedMemberId("");
        loadInfo();
      }
    } finally {
      setBusy(false);
    }
  };

  if (loading || authLoading || (user && accLoading)) {
    return (
      <main className="min-h-screen flex items-center justify-center p-4 bg-gradient-surface">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </main>
    );
  }

  if (loadError || !info) {
    return (
      <main className="min-h-screen flex items-center justify-center p-4 bg-gradient-surface">
        <Card className="w-full max-w-md shadow-card">
          <CardHeader>
            <div className="flex items-center gap-2 text-destructive">
              <AlertCircle className="h-5 w-5" />
              <CardTitle className="text-lg">Link tham gia không khả dụng</CardTitle>
            </div>
            <CardDescription>{loadError || "Link không tồn tại hoặc đã bị tắt."}</CardDescription>
          </CardHeader>
          <CardContent>
            <Button asChild className="w-full">
              <Link to="/login">Đến trang đăng nhập</Link>
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-gradient-surface">
      <Card className="w-full max-w-md shadow-card">
        <CardHeader>
          <div className="flex items-center gap-3 mb-1">
            <img src="/pwa-192x192.png" alt="Bún Pay" className="h-11 w-11 rounded-2xl object-cover shadow-sm" />
            <div>
              <CardTitle className="text-lg">Nhận tài khoản: {info.groupName}</CardTitle>
              <CardDescription>
                Chọn tên của bạn để tự tạo tài khoản hoặc liên kết tài khoản có sẵn.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {info.unlinkedMembers.length === 0 ? (
            <div className="text-center space-y-3 py-4">
              <CheckCircle2 className="h-10 w-10 text-emerald-500 mx-auto" />
              <p className="text-sm font-medium">Tất cả thành viên trong nhóm đều đã có tài khoản!</p>
              <Button asChild className="w-full">
                <Link to="/login">Đăng nhập ngay</Link>
              </Button>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Bước 1: Chọn tên của bạn ({info.unlinkedMembers.length} chưa kích hoạt)
                </Label>
                <div className="relative">
                  <Search className="h-4 w-4 absolute left-2.5 top-2.5 text-muted-foreground" />
                  <Input
                    className="pl-8"
                    placeholder="Tìm tên của bạn..."
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                  />
                </div>
                <div className="max-h-48 overflow-y-auto rounded-lg border divide-y">
                  {filteredMembers.length === 0 ? (
                    <p className="text-xs text-muted-foreground text-center py-3">Không tìm thấy tên phù hợp.</p>
                  ) : (
                    filteredMembers.map((m) => {
                      const active = m.id === selectedMemberId;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => handleSelectMember(m)}
                          className={`w-full text-left px-3 py-2.5 text-sm flex items-center justify-between transition-colors ${
                            active ? "bg-primary/10 font-semibold text-primary" : "hover:bg-accent"
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate">{m.name}</p>
                            {m.nickname && <p className="text-xs text-muted-foreground truncate">{m.nickname}</p>}
                          </div>
                          {active && <Check className="h-4 w-4 shrink-0 text-primary" />}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {selectedMember && (
                user && account ? (
                  <div className="space-y-3 border-t pt-3">
                    <div className="rounded-xl border bg-muted/40 p-3 text-sm space-y-1">
                      <div className="flex items-center gap-2 font-medium text-foreground">
                        <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                        Đang đăng nhập: {account.displayName}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {account.username ? `@${account.username}` : account.email}
                      </p>
                    </div>
                    <Button onClick={handleLinkCurrent} disabled={busy} className="w-full gap-2">
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                      Gắn tài khoản với {selectedMember.name}
                    </Button>
                    <Button
                      variant="outline"
                      className="w-full"
                      disabled={busy}
                      onClick={async () => { await signOut(auth); }}
                    >
                      Đăng xuất để tạo tài khoản mới
                    </Button>
                  </div>
                ) : (
                  <form onSubmit={handleCreate} className="space-y-3 border-t pt-3">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block">
                      Bước 2: Đặt username & mật khẩu cho {selectedMember.name}
                    </Label>
                    <div className="space-y-1.5">
                      <Label htmlFor="join-username">Tên đăng nhập (username)</Label>
                      <Input
                        id="join-username"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        autoCapitalize="none"
                        autoCorrect="off"
                        placeholder="vd: thiennho"
                        required
                      />
                      <p className="text-[11px] text-muted-foreground">3–30 ký tự: chữ thường, số, dấu chấm, gạch ngang/dưới.</p>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="join-password">Mật khẩu (tối thiểu 8 ký tự)</Label>
                      <Input
                        id="join-password"
                        type="password"
                        autoComplete="new-password"
                        minLength={8}
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="join-confirm">Nhập lại mật khẩu</Label>
                      <Input
                        id="join-confirm"
                        type="password"
                        autoComplete="new-password"
                        minLength={8}
                        required
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                      />
                    </div>
                    <Button type="submit" disabled={busy} className="w-full gap-2">
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
                      Tạo tài khoản & nhận tên
                    </Button>
                    <div className="text-center text-xs text-muted-foreground">
                      Đã có tài khoản ở nhóm khác?{" "}
                      <Link
                        to={`/login?next=${encodeURIComponent(`/join/${token}`)}`}
                        className="underline font-medium text-primary"
                      >
                        Đăng nhập để liên kết
                      </Link>
                    </div>
                  </form>
                )
              )}
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
};

export default GroupJoin;
