import { useState } from "react";
import { signOut } from "firebase/auth";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ShieldCheck, LogOut } from "lucide-react";
import { auth } from "@/lib/firebase";
import { apiRequest } from "@/lib/api";
import { accountErrorMessage, isStaffRole } from "@/lib/account";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";

const FirstPassword = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nextUrl = searchParams.get("next");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      toast({ variant: "destructive", title: "Mật khẩu tối thiểu 8 ký tự" });
      return;
    }
    if (newPassword !== confirmPassword) {
      toast({ variant: "destructive", title: "Mật khẩu nhập lại không khớp" });
      return;
    }
    setBusy(true);
    try {
      await apiRequest("POST", "/me/first-password", { newPassword });
      toast({ title: "Đổi mật khẩu thành công!" });
      const account = (await apiRequest("GET", "/me")) as { role: string };
      if (nextUrl && nextUrl.startsWith("/") && !nextUrl.startsWith("//")) {
        navigate(nextUrl, { replace: true });
      } else if (isStaffRole(account.role)) {
        navigate("/platform", { replace: true });
      } else {
        navigate("/me", { replace: true });
      }
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không thể đổi mật khẩu",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center p-4 bg-gradient-surface">
      <Card className="w-full max-w-md shadow-card">
        <CardHeader>
          <div className="flex items-center gap-3 mb-1">
            <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <CardTitle className="text-lg">Đổi mật khẩu lần đầu</CardTitle>
              <CardDescription>Vì lý do bảo mật, hãy đặt mật khẩu mới của riêng bạn.</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="new-password">Mật khẩu mới (tối thiểu 8 ký tự)</Label>
              <Input
                id="new-password"
                type="password"
                autoComplete="new-password"
                minLength={8}
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="confirm-password">Nhập lại mật khẩu mới</Label>
              <Input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                minLength={8}
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? "Đang lưu…" : "Lưu mật khẩu & tiếp tục"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="w-full gap-2 text-muted-foreground"
              onClick={async () => {
                await signOut(auth);
                navigate("/login", { replace: true });
              }}
            >
              <LogOut className="h-4 w-4" />
              Đăng xuất
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
};

export default FirstPassword;
