import { useEffect, useState } from "react";
import { apiRequest } from "@/lib/api";
import { accountErrorMessage, isValidUsername, suggestUsername } from "@/lib/account";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  UserPlus,
  Link2,
  KeyRound,
  Unlink,
  Copy,
  Check,
  Loader2,
  Search,
  Send,
} from "lucide-react";

export type MemberAccountDraft = {
  mode: "skip" | "create" | "link";
  username: string;
  targetAccountUid: string;
};

type MemberAccountInfo = {
  memberId: string;
  name: string;
  accountUid: string | null;
  username: string | null;
  displayName: string | null;
  role: string | null;
  accountStatus: "unlinked" | "pending_first_login" | "active" | "disabled";
  suggestedUsername: string;
};

type SearchAccountItem = {
  uid: string;
  username: string | null;
  displayName: string;
  role: string;
  linkedMemberIdInGroup: string | null;
};

type CredentialsModal = {
  title: string;
  username: string;
  tempPassword?: string;
  inviteUrl?: string;
  memberName: string;
};

const STATUS_BADGE: Record<MemberAccountInfo["accountStatus"], { label: string; className: string }> = {
  unlinked: { label: "Chưa có tài khoản", className: "bg-muted text-muted-foreground" },
  pending_first_login: { label: "Chờ đổi MK lần đầu", className: "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300" },
  active: { label: "Đã kích hoạt", className: "bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300" },
  disabled: { label: "Đang bị khóa", className: "bg-red-100 text-red-800 border-red-200 dark:bg-red-950/40 dark:text-red-300" },
};

/**
 * Shared reusable draft selector for Create Member dialogs.
 */
export function MemberAccountDraftFields({
  groupId,
  memberName,
  value,
  onChange,
}: {
  groupId: string;
  memberName: string;
  value: MemberAccountDraft;
  onChange: (next: MemberAccountDraft) => void;
}) {
  const [searchQ, setSearchQ] = useState("");
  const [results, setResults] = useState<SearchAccountItem[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (value.mode !== "create" || value.username) return;
    if (memberName.trim().length >= 2) {
      onChange({ ...value, username: suggestUsername(memberName) });
    }
  }, [memberName, value.mode]);

  useEffect(() => {
    if (value.mode !== "link") return;
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      apiRequest("GET", `/groups/${groupId}/accounts-search?q=${encodeURIComponent(searchQ)}`)
        .then((res) => {
          if (!cancelled) setResults((res as { items: SearchAccountItem[] }).items || []);
        })
        .catch(() => { if (!cancelled) setResults([]); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [groupId, searchQ, value.mode]);

  return (
    <div className="rounded-xl border bg-muted/30 p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Tài khoản đăng nhập
        </Label>
        <div className="flex flex-wrap gap-1">
          {([
            ["skip", "Để sau"],
            ["create", "Tạo mới"],
            ["link", "Gắn có sẵn"],
          ] as const).map(([mode, label]) => (
            <Button
              key={mode}
              type="button"
              size="sm"
              variant={value.mode === mode ? "default" : "outline"}
              className="h-7 text-xs px-2.5"
              onClick={() => onChange({ ...value, mode })}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      {value.mode === "create" && (
        <div className="space-y-1.5">
          <Label className="text-xs">Tên đăng nhập (username)</Label>
          <Input
            value={value.username}
            onChange={(e) => onChange({ ...value, username: e.target.value.toLowerCase() })}
            placeholder="vd: thiennho"
            autoCapitalize="none"
            autoCorrect="off"
          />
          <p className="text-[11px] text-muted-foreground">
            Hệ thống sẽ tự sinh mật khẩu ngẫu nhiên 8 ký tự để bạn gửi thành viên.
          </p>
        </div>
      )}

      {value.mode === "link" && (
        <div className="space-y-2">
          <div className="relative">
            <Search className="h-3.5 w-3.5 absolute left-2.5 top-2.5 text-muted-foreground" />
            <Input
              className="pl-8 h-8 text-sm"
              placeholder="Tìm theo username hoặc tên..."
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
            />
          </div>
          <div className="max-h-36 overflow-y-auto space-y-1">
            {searching ? (
              <div className="flex items-center justify-center py-3 text-xs text-muted-foreground gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang tìm...
              </div>
            ) : results.length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-2">Không tìm thấy tài khoản phù hợp.</p>
            ) : (
              results.map((acc) => {
                const blocked = Boolean(acc.linkedMemberIdInGroup);
                const selected = value.targetAccountUid === acc.uid;
                return (
                  <button
                    key={acc.uid}
                    type="button"
                    disabled={blocked}
                    onClick={() => onChange({ ...value, targetAccountUid: acc.uid })}
                    className={`w-full text-left px-2.5 py-2 rounded-lg border text-xs flex items-center justify-between transition-colors ${
                      selected ? "border-primary bg-primary/10" : "hover:bg-accent"
                    } ${blocked ? "opacity-50 cursor-not-allowed" : ""}`}
                  >
                    <div className="min-w-0">
                      <p className="font-medium truncate">{acc.displayName}</p>
                      <p className="text-[11px] text-muted-foreground truncate">
                        {acc.username ? `@${acc.username}` : acc.role}
                      </p>
                    </div>
                    {blocked ? (
                      <Badge variant="outline" className="text-[10px]">Đã gắn</Badge>
                    ) : selected ? (
                      <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Shared one-time credentials / invite copy modal.
 */
export function AccountCredentialsDialog({
  data,
  onClose,
}: {
  data: CredentialsModal | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);

  if (!data) return null;

  const message = data.inviteUrl
    ? `Mời ${data.memberName} kích hoạt tài khoản Bún Pay tại đây (hạn 7 ngày):\n${data.inviteUrl}`
    : `Tài khoản Bún Pay cho ${data.memberName}:\n- Tên đăng nhập: ${data.username}\n- Mật khẩu tạm: ${data.tempPassword}\n- Đăng nhập tại: ${typeof window !== "undefined" ? window.location.origin : ""}/login\n(Lần đầu đăng nhập hệ thống sẽ yêu cầu đổi mật khẩu mới)`;

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast({ title: "Đã sao chép!" });
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast({ variant: "destructive", title: "Không sao chép được" });
    }
  };

  return (
    <Dialog open={Boolean(data)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{data.title}</DialogTitle>
          <DialogDescription>
            {data.inviteUrl
              ? "Gửi link mời 1 lần này cho thành viên để họ tự tạo tài khoản hoặc liên kết tài khoản đang có."
              : "Mật khẩu tạm chỉ hiển thị 1 lần duy nhất. Hãy sao chép và gửi cho thành viên."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-1">
          {data.inviteUrl ? (
            <div className="rounded-lg border bg-muted/40 p-3 text-xs break-all font-mono">
              {data.inviteUrl}
            </div>
          ) : (
            <div className="rounded-lg border bg-muted/40 p-3 space-y-1.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Tên đăng nhập:</span>
                <code className="font-mono font-semibold">{data.username}</code>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Mật khẩu tạm:</span>
                <code className="font-mono font-bold text-primary text-base">{data.tempPassword}</code>
              </div>
            </div>
          )}
        </div>
        <DialogFooter className="flex-col sm:flex-row gap-2">
          <Button type="button" variant="outline" onClick={onClose}>Đóng</Button>
          <Button type="button" onClick={() => void handleCopy(message)} className="gap-1.5">
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            Copy tin nhắn gửi
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Shared Edit-Member account management section (used in Members.tsx & SharedBillMembers.tsx).
 * When unlinked: shows Create new / Link existing / Invite link.
 * When linked: shows status badge, Reset Password, Unlink.
 */
export function MemberAccountSection({
  groupId,
  memberId,
  memberName,
  onAccountChanged,
}: {
  groupId: string;
  memberId: string;
  memberName: string;
  onAccountChanged?: (accountUid: string | null) => void;
}) {
  const [info, setInfo] = useState<MemberAccountInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<"create" | "link">("create");
  const [username, setUsername] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [results, setResults] = useState<SearchAccountItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [credentials, setCredentials] = useState<CredentialsModal | null>(null);

  const loadInfo = async () => {
    setLoading(true);
    try {
      const res = (await apiRequest("GET", `/groups/${groupId}/member-accounts`)) as { items: MemberAccountInfo[] };
      const found = (res.items || []).find((it) => it.memberId === memberId) || null;
      setInfo(found);
      if (found && !found.accountUid) {
        setUsername(found.suggestedUsername || suggestUsername(memberName));
      }
    } catch {
      setInfo(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInfo();
  }, [groupId, memberId]);

  useEffect(() => {
    if (info?.accountUid || mode !== "link") return;
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      apiRequest("GET", `/groups/${groupId}/accounts-search?q=${encodeURIComponent(searchQ)}`)
        .then((res) => {
          if (!cancelled) setResults((res as { items: SearchAccountItem[] }).items || []);
        })
        .catch(() => { if (!cancelled) setResults([]); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, 200);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [groupId, searchQ, mode, info?.accountUid]);

  const handleCreate = async () => {
    if (!isValidUsername(username)) {
      toast({ variant: "destructive", title: accountErrorMessage("INVALID_USERNAME") });
      return;
    }
    setBusy(true);
    try {
      const res = (await apiRequest("POST", `/groups/${groupId}/members/${memberId}/create-account`, {
        username: username.trim().toLowerCase(),
        displayName: memberName,
      })) as { uid: string; username: string; tempPassword: string };
      setCredentials({
        title: "Đã tạo tài khoản thành viên",
        username: res.username,
        tempPassword: res.tempPassword,
        memberName,
      });
      onAccountChanged?.(res.uid);
      await loadInfo();
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không tạo được tài khoản",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLink = async (targetUid: string) => {
    setBusy(true);
    try {
      await apiRequest("POST", `/groups/${groupId}/members/${memberId}/link-account`, { accountUid: targetUid });
      toast({ title: "Đã liên kết tài khoản thành công" });
      onAccountChanged?.(targetUid);
      await loadInfo();
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không liên kết được",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUnlink = async () => {
    setBusy(true);
    try {
      await apiRequest("DELETE", `/groups/${groupId}/members/${memberId}/unlink-account`);
      toast({ title: "Đã gỡ liên kết tài khoản" });
      onAccountChanged?.(null);
      await loadInfo();
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không gỡ liên kết được",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async () => {
    setBusy(true);
    try {
      const res = (await apiRequest("POST", `/groups/${groupId}/members/${memberId}/reset-password`)) as {
        username: string | null;
        displayName: string;
        tempPassword: string;
      };
      setCredentials({
        title: "Đã đặt lại mật khẩu tạm",
        username: res.username || res.displayName,
        tempPassword: res.tempPassword,
        memberName,
      });
      await loadInfo();
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không đặt lại được mật khẩu",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleInvite = async () => {
    setBusy(true);
    try {
      const res = (await apiRequest("POST", `/groups/${groupId}/members/${memberId}/invite`)) as {
        inviteUrl: string;
      };
      const fullUrl = res.inviteUrl.startsWith("http")
        ? res.inviteUrl
        : `${window.location.origin}${res.inviteUrl}`;
      setCredentials({
        title: "Link mời kích hoạt tài khoản",
        username: info?.suggestedUsername || "",
        inviteUrl: fullUrl,
        memberName,
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không tạo được link mời",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="rounded-xl border p-3 flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang tải trạng thái tài khoản...
      </div>
    );
  }

  const statusMeta = STATUS_BADGE[info?.accountStatus || "unlinked"];

  return (
    <div className="rounded-xl border bg-muted/20 p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Tài khoản đăng nhập
        </Label>
        <Badge variant="outline" className={`text-[11px] ${statusMeta.className}`}>
          {statusMeta.label}
        </Badge>
      </div>

      {info?.accountUid ? (
        <div className="space-y-2.5">
          <div className="text-sm">
            <p className="font-medium">{info.displayName || memberName}</p>
            {info.username && <p className="text-xs text-muted-foreground">@{info.username}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void handleResetPassword()}
              className="gap-1.5 text-xs"
            >
              <KeyRound className="h-3.5 w-3.5" />
              Đặt lại MK
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void handleUnlink()}
              className="gap-1.5 text-xs text-destructive hover:text-destructive"
            >
              <Unlink className="h-3.5 w-3.5" />
              Gỡ liên kết
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant={mode === "create" ? "default" : "outline"}
              className="h-7 text-xs gap-1"
              onClick={() => setMode("create")}
            >
              <UserPlus className="h-3.5 w-3.5" />
              Tạo mới
            </Button>
            <Button
              type="button"
              size="sm"
              variant={mode === "link" ? "default" : "outline"}
              className="h-7 text-xs gap-1"
              onClick={() => setMode("link")}
            >
              <Link2 className="h-3.5 w-3.5" />
              Gắn có sẵn
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs gap-1"
              disabled={busy}
              onClick={() => void handleInvite()}
            >
              <Send className="h-3.5 w-3.5" />
              Link mời 1 lần
            </Button>
          </div>

          {mode === "create" ? (
            <div className="flex gap-2">
              <Input
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase())}
                placeholder="username"
                autoCapitalize="none"
                autoCorrect="off"
                className="h-8 text-sm"
              />
              <Button type="button" size="sm" disabled={busy} onClick={() => void handleCreate()} className="h-8 shrink-0">
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Tạo TK"}
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="relative">
                <Search className="h-3.5 w-3.5 absolute left-2.5 top-2.5 text-muted-foreground" />
                <Input
                  className="pl-8 h-8 text-sm"
                  placeholder="Tìm theo username hoặc tên..."
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                />
              </div>
              <div className="max-h-36 overflow-y-auto space-y-1">
                {searching ? (
                  <p className="text-xs text-muted-foreground text-center py-2">Đang tìm...</p>
                ) : results.length === 0 ? (
                  <p className="text-xs text-muted-foreground text-center py-2">Không tìm thấy tài khoản.</p>
                ) : (
                  results.map((acc) => {
                    const blocked = Boolean(acc.linkedMemberIdInGroup && acc.linkedMemberIdInGroup !== memberId);
                    return (
                      <div key={acc.uid} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs">
                        <div className="min-w-0">
                          <p className="font-medium truncate">{acc.displayName}</p>
                          <p className="text-[11px] text-muted-foreground truncate">
                            {acc.username ? `@${acc.username}` : acc.role}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy || blocked}
                          className="h-7 text-xs shrink-0"
                          onClick={() => void handleLink(acc.uid)}
                        >
                          {blocked ? "Đã gắn" : "Chọn"}
                        </Button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <AccountCredentialsDialog data={credentials} onClose={() => setCredentials(null)} />
    </div>
  );
}

/**
 * Compact Manager button + dialog to generate/revoke the single shared Group Join Link (/join/:token).
 */
export function GroupJoinLinkButton({
  groupId,
  groupName,
}: {
  groupId: string;
  groupName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<{ active: boolean; expiresAt: number | null; useCount: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [generatedUrl, setGeneratedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadStatus = async () => {
    setLoading(true);
    try {
      const res = (await apiRequest("GET", `/groups/${groupId}/join-link`)) as {
        active: boolean;
        expiresAt: number | null;
        useCount: number;
      };
      setStatus(res);
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  };

  const handleOpen = () => {
    setOpen(true);
    setGeneratedUrl(null);
    void loadStatus();
  };

  const handleCreate = async () => {
    setBusy(true);
    try {
      const res = (await apiRequest("POST", `/groups/${groupId}/join-link`)) as {
        inviteUrl: string;
        expiresAt: number;
      };
      const fullUrl = res.inviteUrl.startsWith("http")
        ? res.inviteUrl
        : `${window.location.origin}${res.inviteUrl}`;
      setGeneratedUrl(fullUrl);
      setStatus({ active: true, expiresAt: res.expiresAt, useCount: 0 });
      toast({ title: "Đã tạo link tham gia nhóm!" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không tạo được link tham gia",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async () => {
    setBusy(true);
    try {
      await apiRequest("DELETE", `/groups/${groupId}/join-link`);
      setGeneratedUrl(null);
      setStatus({ active: false, expiresAt: null, useCount: 0 });
      toast({ title: "Đã thu hồi link tham gia nhóm" });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Không thu hồi được link",
        description: err instanceof Error ? accountErrorMessage(err.message) : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!generatedUrl) return;
    const text = `Anh em nhóm ${groupName || ""} bấm link dưới đây để tự chọn tên & tạo tài khoản Bún Pay (hạn 7 ngày):\n${generatedUrl}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast({ title: "Đã sao chép tin nhắn gửi nhóm!" });
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast({ variant: "destructive", title: "Không sao chép được" });
    }
  };

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={handleOpen} className="gap-1.5">
        <Link2 className="h-4 w-4" />
        <span>Link mời nhóm</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Link mời tham gia nhóm</DialogTitle>
            <DialogDescription>
              Gửi 1 link duy nhất vào nhóm Zalo/Telegram/Slack. Anh em tự chọn tên chưa kích hoạt để tạo username & mật khẩu (hoặc gắn tài khoản sẵn có).
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 py-1">
            {loading ? (
              <div className="flex items-center justify-center py-4 text-xs text-muted-foreground gap-2">
                <Loader2 className="h-4 w-4 animate-spin" /> Đang kiểm tra...
              </div>
            ) : (
              <>
                <div className="rounded-lg border bg-muted/30 p-3 text-sm space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Trạng thái:</span>
                    <Badge variant={status?.active ? "default" : "outline"}>
                      {status?.active ? "Đang mở" : "Chưa có link"}
                    </Badge>
                  </div>
                  {status?.active && (
                    <>
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Đã kích hoạt qua link:</span>
                        <span className="font-semibold text-foreground">{status.useCount} người</span>
                      </div>
                      {status.expiresAt && (
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>Hết hạn:</span>
                          <span>{new Date(status.expiresAt).toLocaleDateString("vi-VN")}</span>
                        </div>
                      )}
                    </>
                  )}
                </div>

                {generatedUrl && (
                  <div className="space-y-2">
                    <div className="rounded-lg border bg-muted/40 p-3 text-xs break-all font-mono">
                      {generatedUrl}
                    </div>
                    <Button type="button" onClick={() => void handleCopy()} className="w-full gap-1.5">
                      {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                      Copy tin nhắn gửi nhóm
                    </Button>
                  </div>
                )}

                {status?.active && !generatedUrl && (
                  <p className="text-[11px] text-muted-foreground">
                    Vì lý do bảo mật, link cũ không hiển thị lại. Nếu cần copy lại hãy bấm <b>Tạo link mới</b> (link cũ sẽ tự hết hiệu lực).
                  </p>
                )}
              </>
            )}
          </div>

          <DialogFooter className="flex-col sm:flex-row gap-2">
            {status?.active && (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleRevoke()} className="text-destructive hover:text-destructive">
                Thu hồi link
              </Button>
            )}
            <Button type="button" disabled={busy} onClick={() => void handleCreate()} className="gap-1.5">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
              {status?.active ? "Tạo link mới" : "Tạo link tham gia"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
