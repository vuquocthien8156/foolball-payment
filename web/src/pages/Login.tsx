import { useState } from "react";
import { signInWithEmailAndPassword, signOut } from "firebase/auth";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { auth } from "@/lib/firebase";
import { apiRequest } from "@/lib/api";
import { groupPath } from "@/lib/groups";
import { isStaffRole, toLoginEmail } from "@/lib/account";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { ThemeToggle } from "@/components/ThemeToggle";

const Login = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nextUrl = searchParams.get("next");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const loginEmail = toLoginEmail(identifier);
      await signInWithEmailAndPassword(auth, loginEmail, password);
      const account = (await apiRequest("GET", "/me")) as {
        role: "owner" | "user" | "member";
        mustChangePassword?: boolean;
      };

      if (account.mustChangePassword) {
        navigate(nextUrl ? `/first-password?next=${encodeURIComponent(nextUrl)}` : "/first-password", { replace: true });
        return;
      }

      if (nextUrl && nextUrl.startsWith("/") && !nextUrl.startsWith("//")) {
        navigate(nextUrl, { replace: true });
        return;
      }

      if (isStaffRole(account.role)) {
        const groups = (await apiRequest("GET", "/platform/groups")) as { id: string }[];
        navigate(account.role === "user" && groups.length === 1 ? groupPath(groups[0].id, "admin") : "/platform", { replace: true });
      } else {
        navigate("/me", { replace: true });
      }
    } catch (error) {
      if (error instanceof Error && error.message === "PLATFORM_ACCESS_DENIED") {
        await signOut(auth);
        toast({ variant: "destructive", title: "Tài khoản không có quyền truy cập" });
      } else {
        toast({
          variant: "destructive",
          title: "Không thể đăng nhập",
          description: "Kiểm tra tên đăng nhập/email, mật khẩu và thử lại.",
        });
      }
    } finally {
      setPassword("");
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen flex flex-col items-center justify-center p-4 bg-gradient-surface">
      <div className="w-full max-w-md space-y-3">
        <div className="flex items-center justify-between">
          <Button asChild variant="ghost" size="sm" className="-ml-2 text-muted-foreground hover:text-foreground gap-1.5">
            <Link to="/">
              <ArrowLeft className="h-4 w-4" />
              <span>Trang chủ</span>
            </Link>
          </Button>
          <ThemeToggle />
        </div>
        <Card className="w-full shadow-card">
          <CardHeader>
            <div className="flex items-center gap-3 mb-2">
              <img src="/pwa-192x192.png" alt="Bún Pay" className="h-12 w-12 rounded-2xl object-cover shadow-sm" />
              <div>
                <CardTitle className="text-xl">Bún Pay</CardTitle>
                <p className="text-xs text-muted-foreground">Đăng nhập tài khoản</p>
              </div>
            </div>
            <CardDescription>Nhập tên đăng nhập (username) hoặc email do quản lý nhóm cấp.</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="login-identifier">Tên đăng nhập hoặc Email</Label>
                <Input
                  id="login-identifier"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  required
                  placeholder="vd: thiennho hoặc email@domain.com"
                  value={identifier}
                  onChange={(event) => setIdentifier(event.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="login-password">Mật khẩu</Label>
                <Input
                  id="login-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </div>
              <Button className="w-full" disabled={busy} type="submit">
                {busy ? "Đang đăng nhập…" : "Đăng nhập"}
              </Button>
              <p className="text-xs text-center text-muted-foreground">
                Quên mật khẩu? Vui lòng liên hệ quản lý nhóm để đặt lại.
              </p>
            </form>
          </CardContent>
        </Card>
      </div>
    </main>
  );
};

export default Login;
