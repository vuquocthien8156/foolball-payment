import { useState } from "react";
import { signInWithEmailAndPassword, signOut } from "firebase/auth";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { auth } from "@/lib/firebase";
import { apiRequest } from "@/lib/api";
import { groupPath } from "@/lib/groups";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { ThemeToggle } from "@/components/ThemeToggle";
const PlatformLogin = () => {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true);
    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
      const account = await apiRequest("GET", "/platform/me");
      const groups: { id: string }[] = await apiRequest("GET", "/platform/groups");
      navigate(account.role === "user" && groups.length === 1 ? groupPath(groups[0].id, "admin") : "/platform");
    } catch (error) {
      if (error instanceof Error && error.message === "PLATFORM_ACCESS_DENIED") {
        await signOut(auth);
        toast({ variant: "destructive", title: "Tài khoản không có quyền truy cập nền tảng" });
      } else toast({ variant: "destructive", title: "Không thể đăng nhập", description: "Kiểm tra email, mật khẩu và thử lại." });
    } finally { setPassword(""); setBusy(false); }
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
          <p className="text-xs text-muted-foreground">Đăng nhập nền tảng</p>
        </div>
      </div>
      <CardDescription>Dùng tài khoản do quản trị viên nền tảng cấp.</CardDescription>
    </CardHeader>
    <CardContent><form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2"><Label htmlFor="platform-email">Email</Label><Input id="platform-email" type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></div>
      <div className="space-y-2"><Label htmlFor="platform-password">Mật khẩu</Label><Input id="platform-password" type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></div>
      <Button className="w-full" disabled={busy} type="submit">{busy ? "Đang đăng nhập…" : "Đăng nhập"}</Button>
    </form></CardContent>
        </Card>
      </div>
    </main>
  );
};
export default PlatformLogin;
