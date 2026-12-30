import { useEffect, useState } from "react";
import { signInWithEmailAndPassword, signOut } from "firebase/auth";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Link2, UserPlus, Loader2, CheckCircle2, AlertCircle } from "lucide-react";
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

type InviteInfo = {
  groupId: string;
  groupName: string;
  groupKind: string;
  memberId: string;
  memberName: string;
  suggestedUsername: string;
  expiresAt: number;
};

const InviteAccept = () => {
  const { token = "" } = useParams();
  const navigate = useNavigate();
  const { user, loading: authLoading } = useAuth();
  const { account, loading: accLoading } = usePlatformAccount();

  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    apiRequest("GET", `/invites/${encodeURIComponent(token)}`)
      .then((data) => {
        if (cancelled) return;
        const invite = data as InviteInfo;
        setInfo(invite);
        setUsername(invite.suggestedUsername || "");
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? accountErrorMessage(err.message) : "Link mời không hợp lệ.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [token]);

  const handleLinkCurrent = async () => {
    if (!info) return;
    setBusy(true);
    try {
      await apiRequest("POST", `/invites/${encodeURIComponent(token)}/accept`, { mode: "link" });
      toast({ title: "Đã liên kết thành công!", description: `Bạn đã gắn tài khoản với ${info.memberName} (${info.groupName}).` });
      navigate(groupPath(info.groupId, "public"), { replace: true });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không thể liên kết",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!info) return;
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
      const res = (await apiRequest("POST", `/invites/${encodeURIComponent(token)}/accept`, {
        mode: "create",
        username,
        password,
        displayName: info.memberName,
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
              <CardTitle className="text-lg">Link mời không khả dụng</CardTitle>
            </div>
            <CardDescription>{loadError || "Link mời không tồn tại."}</CardDescription>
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
              <CardTitle className="text-lg">Lời mời tham gia {info.groupName}</CardTitle>
              <CardDescription>
                Hồ sơ thành viên: <span className="font-semibold text-foreground">{info.memberName}</span>
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {user && account ? (
            <div className="space-y-4">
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
                Liên kết với tài khoản đang đăng nhập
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
            <form onSubmit={handleCreate} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="invite-username">Tên đăng nhập (username)</Label>
                <Input
                  id="invite-username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoCapitalize="none"
                  autoCorrect="off"
                  placeholder="vd: thiennho"
                  required
                />
                <p className="text-xs text-muted-foreground">3–30 ký tự: chữ thường, số, dấu chấm, gạch ngang/dưới.</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="invite-password">Mật khẩu (tối thiểu 8 ký tự)</Label>
                <Input
                  id="invite-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="invite-confirm">Nhập lại mật khẩu</Label>
                <Input
                  id="invite-confirm"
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
                Tạo tài khoản & liên kết
              </Button>
              <div className="text-center text-xs text-muted-foreground">
                Đã có tài khoản ở nhóm khác?{" "}
                <Link
                  to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}
                  className="underline font-medium text-primary"
                >
                  Đăng nhập để liên kết
                </Link>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </main>
  );
};

export default InviteAccept;
