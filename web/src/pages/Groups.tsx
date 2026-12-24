import { useEffect, useState, useMemo, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import { signOut } from "firebase/auth";
import { auth, db } from "@/lib/firebase";
import { collection, addDoc, serverTimestamp } from "firebase/firestore";
import { useAuth } from "@/contexts/AuthContext";
import { apiRequest } from "@/lib/api";
import {
  GROUP_SPORTS,
  SPORT_LABELS,
  SPORT_ICONS,
  GroupSport,
  GroupKind,
  groupKindOf,
  groupPath,
  getSportEmoji,
  getGroupEmoji,
} from "@/lib/groups";
import { usePlatformAccount } from "@/hooks/usePlatformAccount";
import { PayoutAccountForm } from "@/components/settings/PayoutAccountForm";
import { PayosReconcilePanel } from "@/components/payos/PayosReconcilePanel";
import {
  OwnerReconciliationPanel,
  type OwnerReconciliationMatch,
} from "@/components/settlement/OwnerReconciliationPanel";
import {
  getMatchAnomalies,
  isMatchSafeForAutoPayout,
} from "@/components/settlement/matchAnomalies";
import { formatVnd } from "@/lib/bills";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  Users,
  Trash2,
  Shield,
  Loader2,
  UserPlus,
  X,
  Pencil,
  CreditCard,
  Copy,
  ExternalLink,
  QrCode,
  CheckCircle2,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Plus,
  LogOut,
  Trophy,
  Receipt,
  Layers,
  Search,
  MoreVertical,
  FlaskConical,
  History,
  Menu,
  Globe,
  CalendarCheck,
  AlertTriangle,
  Wallet,
} from "lucide-react";

type BankLedgerEntry = {
  id: string;
  type: "in" | "out" | "set";
  amount?: number;
  delta?: number;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  note?: string;
  groupId?: string | null;
  groupName?: string | null;
  memberName?: string | null;
  orderCode?: string | null;
  createdAt?: string | null;
};

type BankAnchorSummary = {
  anchorAmount: number;
  anchorAt: string | null;
  payosInSinceAnchor: number;
  settleOutSinceAnchor: number;
  inCountSinceAnchor: number;
  outCountSinceAnchor: number;
  expectedBalance: number;
};

type Group = {
  id: string;
  name: string;
  sport?: GroupSport;
  kind?: GroupKind;
  status: string;
  role: string;
  ownerUid?: string | null;
  ownerDisplayName?: string | null;
  ownerEmail?: string | null;
  isTest?: boolean;
};

type CoManager = {
  uid: string;
  email: string;
  displayName?: string;
  role: string;
  isOwner?: boolean;
};

export function isTestGroup(g: {
  isTest?: boolean;
  name?: string;
  id?: string;
}): boolean {
  if (typeof g.isTest === "boolean") return g.isTest;
  const name = (g.name || "").toLowerCase();
  const id = (g.id || "").toLowerCase();
  return (
    name.startsWith("[test]") ||
    name.includes("(test)") ||
    id.startsWith("test-") ||
    id.includes("-test") ||
    id === "test"
  );
}

function slugifyName(text: string) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
}

function sanitizeTransferMemo(text: string) {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "D")
    .replace(/[^a-zA-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

function getMatchDateShort(dateVal: any) {
  if (!dateVal) return "";
  const d = dateVal?.toDate ? dateVal.toDate() : new Date(dateVal);
  if (isNaN(d.getTime())) return "";
  return `${String(d.getDate()).padStart(2, "0")}${String(d.getMonth() + 1).padStart(2, "0")}`;
}

const Groups = () => {
  const navigate = useNavigate();
  const { account } = usePlatformAccount();
  const { user } = useAuth();
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  // Create Group State
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [sport, setSport] = useState<GroupSport | "">("");
  const [kind, setKind] = useState<GroupKind>("sports");
  const [isTest, setIsTest] = useState(false);
  const [showCreateMore, setShowCreateMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [autoAddMeMember, setAutoAddMeMember] = useState(true);

  // Edit Group State
  const [editGroup, setEditGroup] = useState<Group | null>(null);
  const [editName, setEditName] = useState("");
  const [editSport, setEditSport] = useState<GroupSport | "">("");
  const [editIsTest, setEditIsTest] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  // Super Admin Settlement Overview State
  const [settlementOpen, setSettlementOpen] = useState(false);
  const [settlementLoading, setSettlementLoading] = useState(false);
  const [settlementData, setSettlementData] = useState<any>(null);
  const [settlementTab, setSettlementTab] = useState<
    "pending" | "owner" | "history" | "payos"
  >("pending");
  const [settlementHistory, setSettlementHistory] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [selectedGroupQr, setSelectedGroupQr] = useState<any>(null);
  const [selectedMatchIds, setSelectedMatchIds] = useState<Set<string>>(
    new Set(),
  );
  const [settlementQr, setSettlementQr] = useState<{
    groupId: string;
    groupName: string;
    recipient: any;
    matches: any[];
    amount: number;
    memo: string;
  } | null>(null);
  const [batchSettlingGid, setBatchSettlingGid] = useState<string | null>(null);
  const [settlingAllPast, setSettlingAllPast] = useState(false);
  const [settlingMatchId, setSettlingMatchId] = useState<string | null>(null);
  const [batchClosingOwner, setBatchClosingOwner] = useState(false);
  const [showOnlyAnomalies, setShowOnlyAnomalies] = useState(false);
  // Server value is the source of truth; the draft only holds what the user is typing.
  const [serverBalance, setServerBalance] = useState<number | null>(null);
  const [balanceDraft, setBalanceDraft] = useState<string>("");
  const [savingBalance, setSavingBalance] = useState(false);
  const [balanceSavedAt, setBalanceSavedAt] = useState<string | null>(null);
  const [balanceAutoUpdatedAt, setBalanceAutoUpdatedAt] = useState<string | null>(null);
  const [showBankLedger, setShowBankLedger] = useState(false);
  const [payoutAccountOpen, setPayoutAccountOpen] = useState(false);
  const balanceEditingRef = useRef(false);
  const balanceSavingRef = useRef(false);

  const formatBalanceTime = (value?: string | null) => {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return "";
    const time = date.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Ho_Chi_Minh" });
    const day = date.toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit", timeZone: "Asia/Ho_Chi_Minh" });
    return `${time} ${day}`;
  };

  const saveBalanceToDb = async (val: string) => {
    const balance = val ? Number(val) : null;
    balanceEditingRef.current = false;
    // Skip when nothing changed or a save is already running (blur + click can fire together).
    if (balance === serverBalance || balanceSavingRef.current) return;
    balanceSavingRef.current = true;
    try {
      setSavingBalance(true);
      const res = await apiRequest("POST", "/platform/settlement/bank-balance", {
        balance,
        previousBalance: serverBalance,
      });
      const saved = res?.actualBankBalance !== undefined ? res.actualBankBalance : balance;
      setServerBalance(saved);
      setBalanceDraft(saved != null ? String(saved) : "");
      if (res?.updatedAt) {
        setBalanceSavedAt(res.updatedAt);
      }
      // Refresh quietly so the balance ledger shows the manual entry.
      fetchSettlementOverview(true);
    } catch (err) {
      if (err instanceof Error && err.message === "BALANCE_CHANGED") {
        toast({
          variant: "destructive",
          title: "Số dư vừa được hệ thống tự cập nhật, vui lòng kiểm tra lại",
        });
        // apiRequest drops the error body, so reload the overview to get the latest server balance.
        fetchSettlementOverview(true);
      } else {
        console.warn("Failed to save bank balance to DB:", err);
        toast({ variant: "destructive", title: "Không thể lưu số dư ngân hàng" });
      }
    } finally {
      balanceSavingRef.current = false;
      setSavingBalance(false);
    }
  };

  const handleActualBalanceChange = (val: string) => {
    balanceEditingRef.current = true;
    const digits = val.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
    setBalanceDraft(digits);
  };

  // Delete Group State
  const [groupToDelete, setGroupToDelete] = useState<Group | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Co-Managers State
  const [selectedGroupForManagers, setSelectedGroupForManagers] =
    useState<Group | null>(null);
  const [coManagers, setCoManagers] = useState<CoManager[]>([]);
  const [loadingManagers, setLoadingManagers] = useState(false);
  const [newManagerEmail, setNewManagerEmail] = useState("");
  const [newManagerRole, setNewManagerRole] = useState<"manager" | "admin">(
    "manager",
  );
  const [addingManager, setAddingManager] = useState(false);

  // Category & Filter State
  const [activeCategory, setActiveCategory] = useState<
    "all" | "sports" | "shared_bills"
  >("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [isTestSectionOpen, setIsTestSectionOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const sportGroups = useMemo(() => {
    return groups.filter((g) => {
      const isSport = groupKindOf(g) !== "shared_bills";
      if (!isSport) return false;
      if (isTestGroup(g)) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return g.name.toLowerCase().includes(q) || g.id.toLowerCase().includes(q);
    });
  }, [groups, searchQuery]);

  const sharedBillGroups = useMemo(() => {
    return groups.filter((g) => {
      const isShared = groupKindOf(g) === "shared_bills";
      if (!isShared) return false;
      if (isTestGroup(g)) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return g.name.toLowerCase().includes(q) || g.id.toLowerCase().includes(q);
    });
  }, [groups, searchQuery]);

  const testGroups = useMemo(() => {
    return groups.filter((g) => {
      if (!isTestGroup(g)) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase().trim();
      return g.name.toLowerCase().includes(q) || g.id.toLowerCase().includes(q);
    });
  }, [groups, searchQuery]);

  const displayedTestGroups = useMemo(() => {
    return testGroups.filter((g) => {
      if (activeCategory === "sports") return groupKindOf(g) !== "shared_bills";
      if (activeCategory === "shared_bills")
        return groupKindOf(g) === "shared_bills";
      return true;
    });
  }, [testGroups, activeCategory]);

  const isTestSectionVisible =
    isTestSectionOpen ||
    (Boolean(searchQuery.trim()) && displayedTestGroups.length > 0);

  const fetchGroups = () => {
    setLoading(true);
    apiRequest("GET", "/platform/groups")
      .then((data) => setGroups(data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchGroups();
  }, []);

  const handleNameChange = (val: string) => {
    setName(val);
    if (!slugManuallyEdited) {
      setSlug(slugifyName(val));
    }
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if ((kind === "sports" && !sport) || name.trim().length < 2) {
      toast({
        variant: "destructive",
        title: "Nhập tên nhóm và chọn môn thể thao",
      });
      return;
    }
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        kind,
        isTest,
        ...(kind === "sports" ? { sport } : {}),
      };
      if (slug.trim()) {
        payload.id = slug.trim().toLowerCase();
      }
      const created = await apiRequest("POST", "/platform/groups", payload);

      if (autoAddMeMember && user) {
        try {
          await addDoc(collection(db, "members"), {
            groupId: created.id,
            name: account?.displayName || user.displayName || "Quản lý nhóm",
            accountUid: user.uid,
            isPlatformOwner: account?.role === "owner",
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } catch (mErr) {
          console.warn("Could not auto-seed creator member:", mErr);
        }
      }

      toast({ title: "Tạo nhóm thành công!" });
      navigate(groupPath(created.id, "admin"));
    } catch (err: any) {
      const msg = err?.message?.includes("GROUP_ID_EXISTS")
        ? "Mã đường dẫn nhóm (slug) đã tồn tại, vui lòng chọn mã khác."
        : "Không thể tạo nhóm. Vui lòng kiểm tra lại.";
      toast({ variant: "destructive", title: "Lỗi", description: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteGroup = async () => {
    if (!groupToDelete) return;
    setIsDeleting(true);
    try {
      await apiRequest("DELETE", `/platform/groups/${groupToDelete.id}`);
      setGroups((prev) => prev.filter((g) => g.id !== groupToDelete.id));
      toast({ title: "Đã xóa nhóm thành công" });
      setGroupToDelete(null);
    } catch {
      toast({
        variant: "destructive",
        title: "Lỗi",
        description: "Không thể xóa nhóm này.",
      });
    } finally {
      setIsDeleting(false);
    }
  };

  const openCoManagers = async (group: Group) => {
    setSelectedGroupForManagers(group);
    setLoadingManagers(true);
    try {
      const data = await apiRequest(
        "GET",
        `/platform/groups/${group.id}/co-managers`,
      );
      setCoManagers(data || []);
    } catch {
      toast({
        variant: "destructive",
        title: "Không thể tải danh sách đồng quản lý",
      });
    } finally {
      setLoadingManagers(false);
    }
  };

  const handleAddCoManager = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroupForManagers || !newManagerEmail.trim()) return;
    setAddingManager(true);
    try {
      await apiRequest(
        "POST",
        `/platform/groups/${selectedGroupForManagers.id}/co-managers`,
        {
          email: newManagerEmail.trim(),
          role: newManagerRole,
        },
      );
      toast({ title: "Đã thêm đồng quản lý thành công!" });
      setNewManagerEmail("");
      const updated = await apiRequest(
        "GET",
        `/platform/groups/${selectedGroupForManagers.id}/co-managers`,
      );
      setCoManagers(updated || []);
    } catch (err: any) {
      const desc = err?.message?.includes("ACCOUNT_NOT_FOUND")
        ? "Không tìm thấy tài khoản với email này. Hãy yêu cầu họ tạo tài khoản trước."
        : "Lỗi khi gán quyền quản lý.";
      toast({ variant: "destructive", title: "Lỗi", description: desc });
    } finally {
      setAddingManager(false);
    }
  };

  const handleRemoveCoManager = async (targetUid: string) => {
    if (!selectedGroupForManagers) return;
    try {
      await apiRequest(
        "DELETE",
        `/platform/groups/${selectedGroupForManagers.id}/co-managers/${targetUid}`,
      );
      setCoManagers((prev) => prev.filter((m) => m.uid !== targetUid));
      toast({ title: "Đã xóa đồng quản lý" });
    } catch {
      toast({ variant: "destructive", title: "Lỗi khi xóa đồng quản lý" });
    }
  };

  const handleToggleTestGroup = async (group: Group) => {
    const nextIsTest = !isTestGroup(group);
    try {
      await apiRequest("PATCH", `/platform/groups/${group.id}`, {
        isTest: nextIsTest,
      });
      setGroups((prev) =>
        prev.map((g) => (g.id === group.id ? { ...g, isTest: nextIsTest } : g)),
      );
      toast({
        title: nextIsTest
          ? "Đã đánh dấu là nhóm thử nghiệm"
          : "Đã chuyển thành nhóm chính thức",
        description: nextIsTest
          ? `Nhóm "${group.name}" đã được chuyển vào mục nhóm thử nghiệm ở cuối trang.`
          : `Nhóm "${group.name}" đã được đưa lên danh sách nhóm chính.`,
      });
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Lỗi",
        description:
          err?.message || "Không thể cập nhật trạng thái thử nghiệm.",
      });
    }
  };

  const openEditGroup = (group: Group) => {
    setEditGroup(group);
    setEditName(group.name);
    setEditSport(group.sport || "");
    setEditIsTest(isTestGroup(group));
  };

  const handleSaveEditGroup = async () => {
    if (
      !editGroup ||
      !editName.trim() ||
      (groupKindOf(editGroup) === "sports" && !editSport)
    )
      return;
    setSavingEdit(true);
    try {
      await apiRequest("PATCH", `/platform/groups/${editGroup.id}`, {
        name: editName.trim(),
        isTest: editIsTest,
        ...(groupKindOf(editGroup) === "sports" ? { sport: editSport } : {}),
      });
      setGroups((prev) =>
        prev.map((g) =>
          g.id === editGroup.id
            ? {
                ...g,
                name: editName.trim(),
                sport: editSport as GroupSport,
                isTest: editIsTest,
              }
            : g,
        ),
      );
      toast({ title: "Đã cập nhật thông tin nhóm" });
      setEditGroup(null);
    } catch (e: any) {
      toast({
        variant: "destructive",
        title: "Lỗi",
        description: e.message || "Không thể cập nhật nhóm",
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const fetchSettlementOverview = async (silent = false) => {
    if (!silent) setSettlementLoading(true);
    try {
      const data = await apiRequest("GET", "/platform/settlement/overview");
      setSettlementData(data);
      const nextBalance = typeof data?.actualBankBalance === "number" ? data.actualBankBalance : null;
      setServerBalance(nextBalance);
      // Do not overwrite what the user is typing right now.
      if (!balanceEditingRef.current) {
        setBalanceDraft(nextBalance != null ? String(nextBalance) : "");
      }
      if (data?.actualBankBalanceUpdatedAt) {
        setBalanceSavedAt(data.actualBankBalanceUpdatedAt);
      }
      setBalanceAutoUpdatedAt(data?.actualBankBalanceAutoUpdatedAt || null);
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Không thể tải dữ liệu đối soát",
      });
    } finally {
      setSettlementLoading(false);
    }
  };

  const fetchSettlementHistory = async () => {
    setHistoryLoading(true);
    try {
      const data = await apiRequest("GET", "/platform/settlement/history");
      setSettlementHistory(data.history || []);
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Không thể tải lịch sử đối soát",
      });
    } finally {
      setHistoryLoading(false);
    }
  };

  const openSettlementOverview = () => {
    setSettlementTab("pending");
    setSettlementOpen(true);
    fetchSettlementOverview();
    fetchSettlementHistory();
  };

  const getVietQrUrl = (recipient: any, amount: number, memo: string) => {
    if (!recipient?.bankBin || !recipient?.accountNumber) return "";
    const bankBin = encodeURIComponent(recipient.bankBin);
    const accNum = encodeURIComponent(recipient.accountNumber);
    const amt = Math.max(0, Math.round(amount));
    const addInfo = encodeURIComponent(memo);
    const accName = encodeURIComponent(recipient.accountHolder || "");
    return `https://img.vietqr.io/image/${bankBin}-${accNum}-compact2.png?amount=${amt}&addInfo=${addInfo}&accountName=${accName}`;
  };

  const toggleMatchSelection = (matchId: string) => {
    setSelectedMatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(matchId)) {
        next.delete(matchId);
      } else {
        next.add(matchId);
      }
      return next;
    });
  };

  const togglePayerMatchesSelection = (matches: any[]) => {
    const regularMatches = matches.filter((m) => !m.isOwnerPayer);
    if (!regularMatches.length) return;
    const allSelected = regularMatches.every((m) => selectedMatchIds.has(m.id));
    setSelectedMatchIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        regularMatches.forEach((m) => next.delete(m.id));
      } else {
        regularMatches.forEach((m) => next.add(m.id));
      }
      return next;
    });
  };

  const toggleGroupMatchesSelection = (item: any) => {
    const regularMatches = (item.pendingMatches || []).filter(
      (m: any) => !m.isOwnerPayer,
    );
    if (!regularMatches.length) return;
    const allSelected = regularMatches.every((m: any) =>
      selectedMatchIds.has(m.id),
    );
    setSelectedMatchIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        regularMatches.forEach((m: any) => next.delete(m.id));
      } else {
        regularMatches.forEach((m: any) => next.add(m.id));
      }
      return next;
    });
  };

  const openSingleMatchQr = (item: any, match: any) => {
    const dateFormatted = getMatchDateShort(match.date);
    const matchIdShort = match.id ? match.id.slice(0, 6).toUpperCase() : "";
    const memo = sanitizeTransferMemo(
      `HT SAN ${dateFormatted} ${matchIdShort}`,
    ).slice(0, 25);
    const amount = Number(match.netPayoutAmount ?? match.totalAmount) || 0;

    setSettlementQr({
      groupId: item.groupId,
      groupName: item.groupName,
      recipient: match.payoutRecipient || item.payoutRecipient,
      matches: [match],
      amount,
      memo,
    });
  };

  const openSelectedMatchesQr = (item: any, matches: any[]) => {
    if (!matches.length) return;
    const totalAmount = matches.reduce(
      (sum: number, m: any) =>
        sum + (Number(m.netPayoutAmount ?? m.totalAmount) || 0),
      0,
    );
    const cleanGroup = sanitizeTransferMemo(item.groupName)
      .replace(/\s+/g, "")
      .slice(0, 8);
    let memo = "";
    if (matches.length === 1) {
      const dStr = getMatchDateShort(matches[0].date);
      const mId = matches[0].id ? matches[0].id.slice(0, 6).toUpperCase() : "";
      memo = sanitizeTransferMemo(`HT SAN ${dStr} ${mId}`).slice(0, 25);
    } else if (matches.length <= 3) {
      const dates = matches
        .map((m) => getMatchDateShort(m.date))
        .filter(Boolean)
        .join(" ");
      const memoCandidate = sanitizeTransferMemo(
        `HT SAN ${cleanGroup} ${dates}`,
      );
      memo =
        memoCandidate.length <= 25
          ? memoCandidate
          : sanitizeTransferMemo(
              `HT SAN ${cleanGroup} ${matches.length}TR`,
            ).slice(0, 25);
    } else {
      memo = sanitizeTransferMemo(
        `HT SAN ${cleanGroup} ${matches.length}TR`,
      ).slice(0, 25);
    }

    const recipientAccounts = new Set(
      matches.map((m) => m.payoutRecipient?.accountNumber || ""),
    );
    if (recipientAccounts.size > 1) {
      toast({
        variant: "destructive",
        title: "Các trận đã chọn có người nhận hoàn tiền khác nhau",
        description: "Không thể tạo 1 QR chung. Hãy hoàn theo từng người ứng.",
      });
      // Block: one QR would send every payer's refund to the first payer's account.
      return;
    }

    setSettlementQr({
      groupId: item.groupId,
      groupName: item.groupName,
      recipient: matches[0]?.payoutRecipient || item.payoutRecipient,
      matches,
      amount: totalAmount,
      memo,
    });
  };

  const openGroupQr = (item: any) => {
    const regularMatches = (item.pendingMatches || []).filter(
      (m: any) => !m.isOwnerPayer,
    );
    openSelectedMatchesQr(item, regularMatches);
  };

  const handleConfirmSettleMatches = async (
    groupId: string,
    matches: any[],
    note?: string,
  ) => {
    if (!matches.length) return;

    setBatchSettlingGid(groupId);
    try {
      const matchIds = matches.map((m: any) => m.id);
      await apiRequest("POST", "/platform/settlement/batch-settle", {
        groupId,
        matchIds,
        note:
          note ||
          `Đã chuyển khoản hoàn tiền qua VietQR (${matches.length} trận)`,
      });
      toast({
        title: "Hoàn tất đối soát",
        description: `Đã xác nhận hoàn tiền thành công cho ${matches.length} trận.`,
      });
      setSelectedMatchIds((prev) => {
        const next = new Set(prev);
        matchIds.forEach((id) => next.delete(id));
        return next;
      });
      setSettlementQr(null);
      setSelectedGroupQr(null);
      await fetchSettlementOverview();
      if (settlementTab === "history") await fetchSettlementHistory();
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Lỗi hoàn tiền",
        description: err?.message || "Không thể cập nhật trạng thái đối soát",
      });
    } finally {
      setBatchSettlingGid(null);
    }
  };

  const handleConfirmSettleFromQr = async () => {
    if (!settlementQr) return;
    await handleConfirmSettleMatches(
      settlementQr.groupId,
      settlementQr.matches,
      `Đã chuyển khoản VietQR: ${settlementQr.memo} (${settlementQr.amount.toLocaleString()}đ)`,
    );
  };

  const handleBatchSettleGroup = async (groupItem: any) => {
    const matchesToSettle = (groupItem?.pendingMatches || []).filter(
      (m: any) => !m.isOwnerPayer,
    );
    if (!matchesToSettle.length) return;

    const uncollectedCount = matchesToSettle.filter(
      (m: any) => !m.isFullyCollected,
    ).length;
    if (uncollectedCount > 0) {
      const confirmed = window.confirm(
        `Cảnh báo: Có ${uncollectedCount} trận chưa thu đủ tiền từ thành viên.\n\nBạn có chắc chắn muốn hoàn tiền cho tất cả ${matchesToSettle.length} trận không?`,
      );
      if (!confirmed) return;
    }

    setBatchSettlingGid(groupItem.groupId);
    try {
      const matchIds = matchesToSettle.map((m: any) => m.id);
      await apiRequest("POST", "/platform/settlement/batch-settle", {
        groupId: groupItem.groupId,
        matchIds,
      });
      toast({
        title: "Đã xác nhận hoàn tiền thành công cho các trận của nhóm",
      });
      setSelectedGroupQr(null);
      await fetchSettlementOverview();
      if (settlementTab === "history") await fetchSettlementHistory();
    } catch {
      toast({ variant: "destructive", title: "Không thể hoàn tất đối soát" });
    } finally {
      setBatchSettlingGid(null);
    }
  };

  const handleSettleSingleMatch = async (
    match: any,
    groupId: string,
    payerName: string,
  ) => {
    const gross = match.grossAmount ?? match.totalAmount;
    const payerShare = match.payerShareAmount || 0;
    const net =
      match.netPayoutAmount ??
      (match.payerSharePaid ? gross : Math.max(0, gross - payerShare));

    let confirmMsg = `Xác nhận hoàn tiền trận đấu cho ${payerName}:\n`;
    confirmMsg += `• Tiền sân gốc: ${gross.toLocaleString()} VND\n`;
    if (payerShare > 0) {
      if (match.payerSharePaid) {
        confirmMsg += `• Phần người ứng: ${payerShare.toLocaleString()} VND (Đã nộp PayOS - Không khấu trừ)\n`;
      } else {
        confirmMsg += `• Khấu trừ phần người ứng: -${payerShare.toLocaleString()} VND (Tự động trừ vì chưa nộp PayOS)\n`;
      }
    }
    confirmMsg += `👉 Thực chuyển cho người ứng: ${net.toLocaleString()} VND\n\n`;

    if (!match.isFullyCollected) {
      confirmMsg += `⚠️ Chú ý: Trận này chưa thu đủ tiền từ các thành viên (Mới thu ${match.collectedAmount?.toLocaleString() || 0} / ${gross.toLocaleString()} VND).\n\n`;
    }
    confirmMsg += `Bạn có chắc chắn muốn xác nhận đã chuyển ${net.toLocaleString()} VND cho người ứng không?`;

    const confirmed = window.confirm(confirmMsg);
    if (!confirmed) return;

    setSettlingMatchId(match.id);
    try {
      await apiRequest("POST", "/platform/settlement/batch-settle", {
        groupId,
        matchIds: [match.id],
        note: `Settled single match for payer ${payerName} (Net: ${net.toLocaleString()}đ, Gross: ${gross.toLocaleString()}đ)`,
      });
      toast({
        title: "Hoàn tiền thành công",
        description: `Đã hoàn tất đối soát ${net.toLocaleString()} VND cho ${payerName}.`,
      });
      await fetchSettlementOverview();
      if (settlementTab === "history") await fetchSettlementHistory();
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Lỗi hoàn tiền",
        description: err.message || "Không thể cập nhật trạng thái trận đấu",
      });
    } finally {
      setSettlingMatchId(null);
    }
  };

  const handleCloseOwnerMatch = async (match: OwnerReconciliationMatch) => {
    const confirmMsg =
      match.missingFromBankAmount > 0
        ? `Trận "${match.groupName}" vẫn còn thiếu ${formatVnd(match.missingFromBankAmount)} vào bank PayOS (Chưa thu: ${formatVnd(match.pendingShareAmount)}, Thu tay ngoài PayOS: ${formatVnd(match.manualCashAmount)}).\n\nBạn có chắc muốn đóng đối soát trận này không?`
        : `Xác nhận đã nhận đủ ${formatVnd(match.payosCollectedAmount)} qua PayOS vào bank và đóng đối soát trận này?`;
    if (!window.confirm(confirmMsg)) return;

    setSettlingMatchId(match.id);
    try {
      await apiRequest("POST", "/platform/settlement/batch-settle", {
        groupId: match.groupId,
        matchIds: [match.id],
        note: "Platform Owner closed fronted match reconciliation",
      });
      toast({
        title: "Đã đóng đối soát trận tự ứng",
        description: `${match.groupName} · PayOS đã vào bank: ${formatVnd(match.payosCollectedAmount)}.`,
      });
      await fetchSettlementOverview();
      if (settlementTab === "history") await fetchSettlementHistory();
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Không thể đóng đối soát",
        description: err?.message || "Vui lòng thử lại sau.",
      });
    } finally {
      setSettlingMatchId(null);
    }
  };

  const handleCloseReadyOwnerMatches = async (
    matches: readonly OwnerReconciliationMatch[],
  ) => {
    if (!matches.length) return;
    const confirmed = window.confirm(
      `Xác nhận đóng đối soát ${matches.length} trận bạn tự ứng đã thu đủ tiền vào bank qua PayOS?`,
    );
    if (!confirmed) return;

    setBatchClosingOwner(true);
    try {
      await apiRequest("POST", "/platform/settlement/batch-settle", {
        matchIds: matches.map((m) => m.id),
        note: `Platform Owner closed ${matches.length} fully-collected fronted matches`,
      });
      toast({
        title: `Đã đóng đối soát ${matches.length} trận thành công`,
      });
      await fetchSettlementOverview();
      if (settlementTab === "history") await fetchSettlementHistory();
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Không thể đóng đối soát",
        description: err?.message || "Vui lòng thử lại sau.",
      });
    } finally {
      setBatchClosingOwner(false);
    }
  };

  const [settlingPayerKey, setSettlingPayerKey] = useState<string | null>(null);

  const handleSettlePayerMatches = async (
    groupId: string,
    payerName: string,
    matches: any[],
  ) => {
    if (!matches?.length) return;
    const uncollectedCount = matches.filter(
      (m: any) => !m.isFullyCollected,
    ).length;
    if (uncollectedCount > 0) {
      const confirmed = window.confirm(
        `Cảnh báo: Có ${uncollectedCount} / ${matches.length} trận chưa thu đủ tiền từ thành viên.\n\nBạn có chắc chắn muốn hoàn tiền cho tất cả ${matches.length} trận của ${payerName} không?`,
      );
      if (!confirmed) return;
    }

    const payerKey = `${groupId}_${payerName}`;
    setSettlingPayerKey(payerKey);
    try {
      const matchIds = matches.map((m: any) => m.id);
      await apiRequest("POST", "/platform/settlement/batch-settle", {
        groupId,
        matchIds,
        note: `Settled all matches for payer ${payerName}`,
      });
      toast({
        title: "Hoàn tất đối soát người ứng",
        description: `Đã hoàn tất đối soát ${matches.length} trận cho ${payerName}.`,
      });
      await fetchSettlementOverview();
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Lỗi hoàn tiền",
        description: err.message || "Không thể cập nhật trạng thái trận đấu",
      });
    } finally {
      setSettlingPayerKey(null);
    }
  };

  const handleSettleAllPast = async () => {
    if (
      !window.confirm(
        "Bạn có chắc muốn đánh dấu tất cả các trận đấu cũ (trước hôm nay) ở mọi nhóm là ĐÃ HOÀN TIỀN?",
      )
    )
      return;
    setSettlingAllPast(true);
    try {
      const res = await apiRequest(
        "POST",
        "/platform/settlement/batch-settle",
        {
          allPast: true,
        },
      );
      toast({
        title: `Đã hoàn tiền ${res?.count || 0} trận đấu cũ thành công`,
      });
      await fetchSettlementOverview();
    } catch {
      toast({ variant: "destructive", title: "Lỗi khi xử lý trận cũ" });
    } finally {
      setSettlingAllPast(false);
    }
  };

  const renderGroupCard = (group: Group) => {
    const isOwnerOrSuper = account?.role === "owner" || group.role === "owner";
    return (
      <Card
        key={group.id}
        onClick={() => navigate(groupPath(group.id, "admin"))}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            navigate(groupPath(group.id, "admin"));
          }
        }}
        className="group relative flex flex-col justify-between shadow-xs hover:shadow-md hover:border-primary/60 transition-all cursor-pointer active:scale-[0.99] bg-card"
      >
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1.5 pr-2">
              <CardTitle className="break-words text-lg font-bold group-hover:text-primary transition-colors">
                {group.name}
              </CardTitle>
              <div
                className="flex items-center gap-1.5 flex-wrap"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex max-w-full items-center gap-1">
                  <a
                    href={`/g/${group.id}/public`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-w-0 items-center gap-1 break-all font-mono text-xs text-muted-foreground hover:text-primary hover:underline transition-colors"
                    title="Mở cổng thông tin công khai trong tab mới"
                  >
                    /g/{group.id}
                    <ExternalLink className="h-3 w-3 shrink-0 opacity-70" />
                  </a>

                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
                    title="Sao chép link công khai"
                    onClick={(e) => {
                      e.stopPropagation();
                      navigator.clipboard.writeText(
                        `${window.location.origin}/g/${group.id}/public`,
                      );
                      toast({
                        title: "Đã sao chép link công khai",
                        description: `${window.location.origin}/g/${group.id}/public`,
                      });
                    }}
                  >
                    <Copy className="h-3 w-3" />
                  </Button>
                </div>

                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-5 px-1.5 text-[11px] font-normal gap-1 text-muted-foreground hover:text-foreground border-dashed"
                      onClick={(e) => e.stopPropagation()}
                      title="Xem các liên kết công khai của nhóm"
                    >
                      <Globe className="h-2.5 w-2.5 text-primary" />
                      <span>Public Links</span>
                      <ChevronDown className="h-2.5 w-2.5 opacity-60" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="w-56"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <DropdownMenuLabel className="text-xs font-semibold">
                      Liên kết công khai
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator />

                    <div className="flex items-center justify-between px-2 py-1.5 text-xs hover:bg-muted/50 rounded-sm">
                      <a
                        href={`/g/${group.id}/public`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 flex-1 truncate font-medium hover:text-primary"
                      >
                        <Globe className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                        <span className="truncate">Cổng thông tin nhóm</span>
                        <ExternalLink className="h-3 w-3 opacity-50 shrink-0 ml-auto" />
                      </a>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 shrink-0 ml-1"
                        title="Sao chép"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigator.clipboard.writeText(
                            `${window.location.origin}/g/${group.id}/public`,
                          );
                          toast({
                            title: "Đã sao chép link",
                            description: `${window.location.origin}/g/${group.id}/public`,
                          });
                        }}
                      >
                        <Copy className="h-3 w-3" />
                      </Button>
                    </div>

                    <div className="flex items-center justify-between px-2 py-1.5 text-xs hover:bg-muted/50 rounded-sm">
                      <a
                        href={`/g/${group.id}/public/pay`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 flex-1 truncate font-medium hover:text-primary"
                      >
                        <CreditCard className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                        <span className="truncate">Trang thanh toán (Pay)</span>
                        <ExternalLink className="h-3 w-3 opacity-50 shrink-0 ml-auto" />
                      </a>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 shrink-0 ml-1"
                        title="Sao chép"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigator.clipboard.writeText(
                            `${window.location.origin}/g/${group.id}/public/pay`,
                          );
                          toast({
                            title: "Đã sao chép link",
                            description: `${window.location.origin}/g/${group.id}/public/pay`,
                          });
                        }}
                      >
                        <Copy className="h-3 w-3" />
                      </Button>
                    </div>

                    {groupKindOf(group) === "sports" && (
                      <>
                        <div className="flex items-center justify-between px-2 py-1.5 text-xs hover:bg-muted/50 rounded-sm">
                          <a
                            href={`/g/${group.id}/public/attendance`}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center gap-2 flex-1 truncate font-medium hover:text-primary"
                          >
                            <CalendarCheck className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                            <span className="truncate">Điểm danh trận đấu</span>
                            <ExternalLink className="h-3 w-3 opacity-50 shrink-0 ml-auto" />
                          </a>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 shrink-0 ml-1"
                            title="Sao chép"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigator.clipboard.writeText(
                                `${window.location.origin}/g/${group.id}/public/attendance`,
                              );
                              toast({
                                title: "Đã sao chép link",
                                description: `${window.location.origin}/g/${group.id}/public/attendance`,
                              });
                            }}
                          >
                            <Copy className="h-3 w-3" />
                          </Button>
                        </div>

                        <div className="flex items-center justify-between px-2 py-1.5 text-xs hover:bg-muted/50 rounded-sm">
                          <a
                            href={`/g/${group.id}/public/ratings`}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center gap-2 flex-1 truncate font-medium hover:text-primary"
                          >
                            <Trophy className="h-3.5 w-3.5 text-yellow-500 shrink-0" />
                            <span className="truncate">
                              Bảng xếp hạng / Ratings
                            </span>
                            <ExternalLink className="h-3 w-3 opacity-50 shrink-0 ml-auto" />
                          </a>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-6 w-6 shrink-0 ml-1"
                            title="Sao chép"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigator.clipboard.writeText(
                                `${window.location.origin}/g/${group.id}/public/ratings`,
                              );
                              toast({
                                title: "Đã sao chép link",
                                description: `${window.location.origin}/g/${group.id}/public/ratings`,
                              });
                            }}
                          >
                            <Copy className="h-3 w-3" />
                          </Button>
                        </div>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
            <div
              className="flex items-center gap-1.5 shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              {isTestGroup(group) && (
                <Badge
                  variant="outline"
                  className="text-[11px] font-normal border-amber-500/40 text-amber-600 dark:text-amber-400 bg-amber-500/10"
                >
                  Thử nghiệm
                </Badge>
              )}
              <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium flex items-center gap-1">
                <span>{getGroupEmoji(group)}</span>
                <span>
                  {groupKindOf(group) === "shared_bills"
                    ? "Chia tiền"
                    : SPORT_LABELS[group.sport || "other"]}
                </span>
              </span>
              {isOwnerOrSuper && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-foreground rounded-full"
                      onClick={(e) => e.stopPropagation()}
                      title="Tùy chọn nhóm"
                    >
                      <MoreVertical className="h-4 w-4" />
                      <span className="sr-only">Tùy chọn nhóm</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="w-52"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        window.open(
                          `${window.location.origin}/g/${group.id}/public`,
                          "_blank",
                        );
                      }}
                      className="cursor-pointer gap-2"
                    >
                      <ExternalLink className="h-4 w-4" />
                      <span>Mở trang công khai</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        navigator.clipboard.writeText(
                          `${window.location.origin}/g/${group.id}/public`,
                        );
                        toast({
                          title: "Đã sao chép link công khai",
                          description: `${window.location.origin}/g/${group.id}/public`,
                        });
                      }}
                      className="cursor-pointer gap-2"
                    >
                      <Copy className="h-4 w-4" />
                      <span>Sao chép link công khai</span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        openEditGroup(group);
                      }}
                      className="cursor-pointer gap-2"
                    >
                      <Pencil className="h-4 w-4" />
                      <span>Chỉnh sửa thông tin</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleTestGroup(group);
                      }}
                      className="cursor-pointer gap-2"
                    >
                      <FlaskConical className="h-4 w-4 text-amber-500" />
                      <span>
                        {isTestGroup(group)
                          ? "Bỏ đánh dấu thử nghiệm"
                          : "Đánh dấu là nhóm test"}
                      </span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        openCoManagers(group);
                      }}
                      className="cursor-pointer gap-2"
                    >
                      <Users className="h-4 w-4" />
                      <span>Phân quyền đồng quản lý</span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={(e) => {
                        e.stopPropagation();
                        setGroupToDelete(group);
                      }}
                      className="text-destructive focus:text-destructive cursor-pointer gap-2"
                    >
                      <Trash2 className="h-4 w-4" />
                      <span>Xóa nhóm</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 pt-0">
          <div className="space-y-1 text-sm border-t pt-2.5">
            <div className="flex items-center justify-between text-muted-foreground text-xs">
              <span>Vai trò của bạn:</span>
              <span className="font-semibold text-foreground">
                {group.role === "super_admin"
                  ? "Super Admin (Nền tảng)"
                  : group.role === "owner"
                    ? "Chủ nhóm (Owner)"
                    : group.role === "manager"
                      ? "Quản lý"
                      : "Quản trị viên"}
              </span>
            </div>
            <div className="flex items-center justify-between text-muted-foreground text-xs">
              <span>Chủ nhóm:</span>
              <span
                className="font-medium text-foreground truncate max-w-[150px]"
                title={group.ownerDisplayName || group.ownerEmail || ""}
              >
                {group.ownerDisplayName ||
                  group.ownerEmail ||
                  (group.ownerUid ? "Chủ nhóm" : "Hệ thống")}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-muted-foreground pt-1 border-t">
            <span className="text-[11px]">Nhấn để vào quản lý</span>
            <span className="inline-flex items-center font-medium text-primary group-hover:translate-x-0.5 transition-transform">
              Mở nhóm <ArrowRight className="h-3 w-3 ml-1" />
            </span>
          </div>
        </CardContent>
      </Card>
    );
  };

  return (
    <main className="container max-w-5xl py-8 space-y-6">
      {/* Mobile Drawer Navigation */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent
          side="left"
          className="w-[300px] sm:w-[350px] p-0 flex flex-col h-full"
        >
          <SheetHeader className="p-4 border-b text-left">
            <div className="flex items-center gap-3">
              <img
                src="/pwa-192x192.png"
                alt="Bún Pay"
                className="h-10 w-10 rounded-xl object-cover shadow-xs shrink-0"
              />
              <div className="min-w-0">
                <SheetTitle className="text-base font-bold truncate">
                  Bún Pay Platform
                </SheetTitle>
                <p className="text-xs text-muted-foreground truncate">
                  {account?.displayName || user?.displayName || "Tài khoản"}
                </p>
              </div>
            </div>
            <div className="mt-2 pt-2 border-t flex items-center justify-between text-xs">
              <span className="text-muted-foreground truncate max-w-[170px]">
                {account?.email || user?.email}
              </span>
              <Badge
                variant="outline"
                className="text-[10px] shrink-0 font-normal"
              >
                {account?.role === "owner" ? "👑 Owner" : "Quản lý"}
              </Badge>
            </div>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto p-3 space-y-4 text-xs">
            {/* THAO TÁC CHÍNH */}
            <div className="space-y-1">
              <p className="px-2 pb-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground/70">
                Thao tác chính
              </p>
              <Button
                variant="outline"
                className="w-full justify-start gap-2.5 h-9 text-xs"
                onClick={() => {
                  setMobileMenuOpen(false);
                  setName("");
                  setSlug("");
                  setSlugManuallyEdited(false);
                  setSport("");
                  setKind("sports");
                  setIsTest(false);
                  setOpen(true);
                }}
              >
                <Plus className="h-4 w-4 text-primary" />
                <span>Tạo nhóm mới</span>
              </Button>

              {account && (
                <Button
                  variant="outline"
                  className="w-full justify-start gap-2.5 h-9 text-xs border-emerald-500/40 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    openSettlementOverview();
                  }}
                >
                  <CreditCard className="h-4 w-4 text-emerald-600" />
                  <span className="truncate">
                    {account?.role === "owner"
                      ? "Đối soát hoàn tiền nền tảng"
                      : "Đối soát & Theo dõi hoàn tiền"}
                  </span>
                </Button>
              )}

              {account && (
                <Button
                  variant="ghost"
                  className="w-full justify-start gap-2.5 h-9 text-xs"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setPayoutAccountOpen(true);
                  }}
                >
                  <Wallet className="h-4 w-4 text-emerald-600" />
                  <span>Tài khoản hoàn tiền</span>
                </Button>
              )}

              {account?.role === "owner" && (
                <Button
                  variant="ghost"
                  className="w-full justify-start gap-2.5 h-9 text-xs"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    navigate("/platform/accounts");
                  }}
                >
                  <Users className="h-4 w-4 text-blue-600" />
                  <span>Quản lý Tài khoản (Owner)</span>
                </Button>
              )}
            </div>

            {/* BỘ LỌC NHÓM */}
            <div className="space-y-1 border-t pt-3">
              <p className="px-2 pb-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground/70">
                Bộ lọc danh sách nhóm
              </p>
              <button
                type="button"
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-colors ${
                  activeCategory === "all"
                    ? "bg-muted font-semibold text-primary"
                    : "text-muted-foreground hover:bg-muted/60"
                }`}
                onClick={() => {
                  setActiveCategory("all");
                  setMobileMenuOpen(false);
                }}
              >
                <div className="flex items-center gap-2.5">
                  <Layers className="h-4 w-4" />
                  <span>Tất cả nhóm</span>
                </div>
                <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                  {groups.length}
                </Badge>
              </button>

              <button
                type="button"
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-colors ${
                  activeCategory === "sports"
                    ? "bg-muted font-semibold text-primary"
                    : "text-muted-foreground hover:bg-muted/60"
                }`}
                onClick={() => {
                  setActiveCategory("sports");
                  setMobileMenuOpen(false);
                }}
              >
                <div className="flex items-center gap-2.5">
                  <Trophy className="h-4 w-4 text-amber-500" />
                  <span>Nhóm Thể thao</span>
                </div>
                <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                  {sportGroups.length}
                </Badge>
              </button>

              <button
                type="button"
                className={`w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs transition-colors ${
                  activeCategory === "shared_bills"
                    ? "bg-muted font-semibold text-primary"
                    : "text-muted-foreground hover:bg-muted/60"
                }`}
                onClick={() => {
                  setActiveCategory("shared_bills");
                  setMobileMenuOpen(false);
                }}
              >
                <div className="flex items-center gap-2.5">
                  <Receipt className="h-4 w-4 text-emerald-500" />
                  <span>Quỹ chung / Chi tiêu</span>
                </div>
                <Badge variant="secondary" className="text-[10px] px-1.5 py-0">
                  {sharedBillGroups.length}
                </Badge>
              </button>
            </div>

            {/* VÀO NHANH NHÓM */}
            {groups.length > 0 && (
              <div className="space-y-1 border-t pt-3">
                <p className="px-2 pb-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground/70">
                  Vào nhanh nhóm
                </p>
                <div className="space-y-0.5 max-h-[220px] overflow-y-auto pr-1">
                  {groups.slice(0, 12).map((g) => {
                    const isShared = groupKindOf(g) === "shared_bills";
                    const isTest = isTestGroup(g);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          try {
                            localStorage.setItem("lastActiveGroupId", g.id);
                          } catch {}
                          navigate(`/g/${g.id}/admin`);
                        }}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-xs text-muted-foreground hover:bg-muted/80 hover:text-foreground transition-colors text-left"
                      >
                        <div className="min-w-0 flex-1 mr-2">
                          <p className="font-medium truncate text-foreground">
                            {g.name}
                          </p>
                          <p className="text-[10px] text-muted-foreground/80 truncate">
                            @{g.id}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {isTest && (
                            <Badge
                              variant="outline"
                              className="text-[9px] px-1 py-0 border-amber-500/40 text-amber-600 bg-amber-500/10"
                            >
                              Test
                            </Badge>
                          )}
                          <Badge
                            variant="secondary"
                            className="text-[10px] px-1.5 py-0 flex items-center gap-1"
                          >
                            <span>{getGroupEmoji(g)}</span>
                            <span>
                              {isShared
                                ? "Chia tiền"
                                : g.sport
                                  ? SPORT_LABELS[g.sport as GroupSport] ||
                                    g.sport
                                  : "Thể thao"}
                            </span>
                          </Badge>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Footer: Sign out */}
          <div className="p-3 border-t bg-muted/20">
            <Button
              variant="ghost"
              className="w-full justify-start gap-2.5 text-xs text-destructive hover:text-destructive hover:bg-destructive/10 h-9"
              onClick={async () => {
                setMobileMenuOpen(false);
                await signOut(auth);
                navigate("/platform/login");
              }}
            >
              <LogOut className="h-4 w-4" />
              <span>Đăng xuất</span>
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <header className="flex items-start justify-between gap-2 sm:flex-wrap sm:items-center sm:gap-4 border-b pb-6">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setMobileMenuOpen(true)}
            className="shrink-0 h-9 w-9 text-muted-foreground hover:text-foreground"
            aria-label="Mở menu"
          >
            <Menu className="h-5 w-5" />
          </Button>

          <img
            src="/pwa-192x192.png"
            alt="Bún Pay"
            className="h-11 w-11 rounded-2xl object-cover shadow-sm shrink-0"
          />
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
              Quản lý Nhóm
            </h1>
            <div className="flex items-center gap-2 mt-0.5 sm:mt-1 flex-wrap">
              <span className="text-xs sm:text-sm font-medium text-foreground">
                {account?.displayName || user?.displayName || "Tài khoản"}
              </span>
              <span className="text-[11px] sm:text-xs text-muted-foreground hidden sm:inline">
                ({account?.email || user?.email})
              </span>
              <Badge
                variant="outline"
                className="text-[10px] sm:text-[11px] font-normal"
              >
                {account?.role === "owner" ? "Chủ nền tảng (Owner)" : "Quản lý"}
              </Badge>
            </div>
          </div>
        </div>

        <nav
          className="flex items-center gap-2 sm:gap-2.5"
          aria-label="Thao tác nhanh"
        >
          {account && (
            <Button
              variant="outline"
              onClick={openSettlementOverview}
              className="hidden sm:inline-flex gap-2 border-emerald-500/40 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10"
            >
              <CreditCard className="h-4 w-4" />
              <span className="hidden lg:inline">
                {account?.role === "owner"
                  ? "Đối soát hoàn tiền nền tảng"
                  : "Đối soát & Theo dõi hoàn tiền"}
              </span>
              <span className="lg:hidden">Đối soát</span>
            </Button>
          )}

          <Button
            onClick={() => {
              setName("");
              setSlug("");
              setSlugManuallyEdited(false);
              setSport("");
              setKind("sports");
              setIsTest(false);
              setOpen(true);
            }}
            className="hidden sm:inline-flex gap-1.5 shadow-xs"
          >
            <Plus className="h-4 w-4" />
            <span>Tạo nhóm mới</span>
          </Button>

          {/* User Profile & Account Dropdown Menu */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className="relative h-10 w-10 rounded-full p-0 hover:bg-muted focus-visible:ring-2"
              >
                <Avatar className="h-9 w-9 border border-border">
                  <AvatarFallback className="bg-primary/10 text-primary font-bold">
                    {(
                      account?.displayName ||
                      user?.displayName ||
                      account?.email ||
                      "U"
                    )
                      .charAt(0)
                      .toUpperCase()}
                  </AvatarFallback>
                </Avatar>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel className="font-normal">
                <div className="flex flex-col space-y-1">
                  <p className="text-sm font-medium leading-none">
                    {account?.displayName || user?.displayName || "Tài khoản"}
                  </p>
                  <p className="text-xs leading-none text-muted-foreground truncate">
                    {account?.email || user?.email}
                  </p>
                  <span className="text-[11px] text-primary font-medium mt-1">
                    {account?.role === "owner"
                      ? "👑 Chủ nền tảng (Owner)"
                      : "Quản lý"}
                  </span>
                </div>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {account && (
                <DropdownMenuItem
                  className="cursor-pointer gap-2 flex items-center"
                  onClick={() => setPayoutAccountOpen(true)}
                >
                  <Wallet className="h-4 w-4" />
                  <span>Tài khoản hoàn tiền</span>
                </DropdownMenuItem>
              )}
              {account?.role === "owner" && (
                <DropdownMenuItem asChild>
                  <Link
                    to="/platform/accounts"
                    className="cursor-pointer gap-2 flex items-center"
                  >
                    <Users className="h-4 w-4" />
                    <span>Quản lý Tài khoản</span>
                  </Link>
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive cursor-pointer gap-2 flex items-center"
                onClick={async () => {
                  await signOut(auth);
                  navigate("/platform/login");
                }}
              >
                <LogOut className="h-4 w-4" />
                <span>Đăng xuất</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </nav>
      </header>

      {/* Filter / Search Bar */}
      {!loading && !error && groups.length > 0 && (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="flex max-w-full items-center gap-1.5 overflow-x-auto p-1 bg-muted/60 rounded-lg w-fit [&>button]:shrink-0">
            <Button
              variant={activeCategory === "all" ? "secondary" : "ghost"}
              size="sm"
              className="text-xs h-10 gap-1.5 font-medium"
              onClick={() => setActiveCategory("all")}
            >
              <Layers className="h-3.5 w-3.5" />
              Tất cả
              <span className="ml-1 rounded-full bg-background px-1.5 py-0.2 text-[11px] font-semibold">
                {groups.length}
              </span>
            </Button>
            <Button
              variant={activeCategory === "sports" ? "secondary" : "ghost"}
              size="sm"
              className="text-xs h-10 gap-1.5 font-medium"
              onClick={() => setActiveCategory("sports")}
            >
              <Trophy className="h-3.5 w-3.5 text-amber-500" />
              Thể thao
              <span className="ml-1 rounded-full bg-background px-1.5 py-0.2 text-[11px] font-semibold">
                {groups.filter((g) => groupKindOf(g) !== "shared_bills").length}
              </span>
            </Button>
            <Button
              variant={
                activeCategory === "shared_bills" ? "secondary" : "ghost"
              }
              size="sm"
              className="text-xs h-10 gap-1.5 font-medium"
              onClick={() => setActiveCategory("shared_bills")}
            >
              <Receipt className="h-3.5 w-3.5 text-blue-500" />
              Chia tiền định kỳ
              <span className="ml-1 rounded-full bg-background px-1.5 py-0.2 text-[11px] font-semibold">
                {groups.filter((g) => groupKindOf(g) === "shared_bills").length}
              </span>
            </Button>
          </div>

          <div className="relative w-full sm:w-64">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Tìm kiếm nhóm..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-8 h-10 text-sm"
            />
          </div>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center p-12">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      ) : error ? (
        <p role="alert">Không thể tải nhóm. Vui lòng tải lại trang.</p>
      ) : groups.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          Bạn chưa có nhóm nào. Bấm &quot;Tạo nhóm mới&quot; để bắt đầu.
        </p>
      ) : (
        <div className="space-y-8">
          {/* SECTION 1: Nhóm Thể thao */}
          {(activeCategory === "all" || activeCategory === "sports") && (
            <section className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
                    <Trophy className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-bold tracking-tight">
                        Nhóm Thể thao
                      </h2>
                      <Badge
                        variant="secondary"
                        className="text-xs font-medium"
                      >
                        {sportGroups.length} nhóm
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Bóng đá, Cầu lông và các hoạt động thể thao chia tiền theo
                      trận
                    </p>
                  </div>
                </div>
                {activeCategory === "sports" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs h-10 shrink-0 gap-1.5"
                    onClick={() => {
                      setName("");
                      setSlug("");
                      setSlugManuallyEdited(false);
                      setSport("");
                      setKind("sports");
                      setIsTest(false);
                      setOpen(true);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" /> Tạo nhóm thể thao
                  </Button>
                )}
              </div>

              {sportGroups.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  {searchQuery
                    ? "Không tìm thấy nhóm thể thao nào phù hợp."
                    : "Chưa có nhóm thể thao nào."}
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {sportGroups.map((group) => renderGroupCard(group))}
                </div>
              )}
            </section>
          )}

          {/* SECTION 2: Nhóm Chia tiền định kỳ (Shared Bills) */}
          {(activeCategory === "all" || activeCategory === "shared_bills") && (
            <section
              className={`space-y-3.5 ${activeCategory === "all" ? "pt-6 border-t" : ""}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400">
                    <Receipt className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-bold tracking-tight">
                        Nhóm Chia tiền định kỳ (Shared Bills)
                      </h2>
                      <Badge
                        variant="secondary"
                        className="text-xs font-medium"
                      >
                        {sharedBillGroups.length} nhóm
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Netflix, Spotify, sinh hoạt dùng chung và thu chi định kỳ
                    </p>
                  </div>
                </div>
                {activeCategory === "shared_bills" && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-xs h-10 shrink-0 gap-1.5"
                    onClick={() => {
                      setName("");
                      setSlug("");
                      setSlugManuallyEdited(false);
                      setSport("");
                      setKind("shared_bills");
                      setIsTest(false);
                      setOpen(true);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" /> Tạo nhóm chia tiền
                  </Button>
                )}
              </div>

              {sharedBillGroups.length === 0 ? (
                <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                  {searchQuery
                    ? "Không tìm thấy nhóm chia tiền nào phù hợp."
                    : "Chưa có nhóm chia tiền định kỳ nào."}
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {sharedBillGroups.map((group) => renderGroupCard(group))}
                </div>
              )}
            </section>
          )}

          {/* SECTION 3: Nhóm Thử Nghiệm (Test Groups) - Collapsible */}
          {displayedTestGroups.length > 0 && (
            <section className="pt-6 border-t space-y-3.5">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setIsTestSectionOpen((prev) => !prev)}
                  className="flex items-center gap-2.5 text-left group/btn hover:opacity-80 transition-opacity"
                >
                  <div className="p-2 rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
                    <FlaskConical className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-bold tracking-tight">
                        Nhóm Thử Nghiệm (Test)
                      </h2>
                      <Badge
                        variant="outline"
                        className="text-xs border-amber-500/40 text-amber-600 dark:text-amber-400 bg-amber-500/10 font-medium"
                      >
                        {displayedTestGroups.length} nhóm
                      </Badge>
                      {isTestSectionVisible ? (
                        <ChevronUp className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Các nhóm thử nghiệm được gom lại ở đây để giảm sự ưu tiên
                      và không làm phân tâm các nhóm chính
                    </p>
                  </div>
                </button>

                <Button
                  variant="ghost"
                  size="sm"
                  className="text-xs text-muted-foreground hover:text-foreground gap-1"
                  onClick={() => setIsTestSectionOpen((prev) => !prev)}
                >
                  {isTestSectionVisible ? "Thu gọn" : "Mở rộng danh sách"}
                </Button>
              </div>

              {isTestSectionVisible && (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 pt-2">
                  {displayedTestGroups.map((group) => renderGroupCard(group))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* Dialog Tạo Nhóm */}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setShowCreateMore(false);
        }}
      >
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Tạo nhóm mới</DialogTitle>
            <DialogDescription>
              Nhập thông tin nhóm, môn thể thao và mã đường dẫn URL.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={handleCreate}>
            <div>
              <Label htmlFor="group-name">Tên nhóm</Label>
              <Input
                id="group-name"
                required
                minLength={2}
                maxLength={60}
                placeholder="VD: Cầu Lông Cuối Tuần"
                value={name}
                onChange={(event) => handleNameChange(event.target.value)}
              />
            </div>

            <div>
              <Label htmlFor="group-slug">Mã đường dẫn nhóm (URL Slug)</Label>
              <Input
                id="group-slug"
                placeholder="VD: cau-long-cuoi-tuan"
                value={slug}
                onChange={(event) => {
                  setSlug(event.target.value);
                  setSlugManuallyEdited(true);
                }}
              />
              <p className="text-xs text-muted-foreground mt-1">
                Link truy cập:{" "}
                <span className="font-mono text-foreground font-medium">
                  /g/{slug || "slug-nhom"}
                </span>
              </p>
            </div>

            <div>
              <Label htmlFor="group-kind">Loại nhóm</Label>
              <Select
                value={kind}
                onValueChange={(value: GroupKind) => setKind(value)}
              >
                <SelectTrigger id="group-kind">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="sports">Thể thao</SelectItem>
                  <SelectItem value="shared_bills">
                    Chia tiền và thu định kỳ
                  </SelectItem>
                </SelectContent>
              </Select>
              <p className="mt-1 text-xs text-muted-foreground">
                Chọn chia tiền cho Netflix, dịch vụ định kỳ và các chi phí dùng
                chung. Không thể đổi loại nhóm sau khi tạo.
              </p>
            </div>
            {kind === "sports" && (
              <div>
                <Label htmlFor="group-sport">Môn thể thao</Label>
                <Select
                  value={sport}
                  onValueChange={(value: GroupSport) => setSport(value)}
                  required
                >
                  <SelectTrigger id="group-sport">
                    <SelectValue placeholder="Chọn môn thể thao" />
                  </SelectTrigger>
                  <SelectContent>
                    {GROUP_SPORTS.map((value) => (
                      <SelectItem key={value} value={value}>
                        <span className="flex items-center gap-1.5">
                          <span>{SPORT_ICONS[value]}</span>
                          <span>{SPORT_LABELS[value]}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="flex items-start space-x-2 pt-2 border-t">
              <Checkbox
                id="auto-add-member"
                checked={autoAddMeMember}
                onCheckedChange={(checked) => setAutoAddMeMember(!!checked)}
                className="mt-0.5"
              />
              <div className="grid gap-0.5 leading-none">
                <Label
                  htmlFor="auto-add-member"
                  className="text-xs font-medium cursor-pointer"
                >
                  Tự động thêm tôi làm thành viên trong nhóm này
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Tạo hồ sơ thành viên gắn liền với tài khoản của bạn để dễ dàng
                  điểm danh và tự động theo dõi tiền hoàn khi ứng tiền sân.
                </p>
              </div>
            </div>

            <details className="border-t pt-2" open={showCreateMore} onToggle={(e) => setShowCreateMore(e.currentTarget.open)}>
              <summary className="cursor-pointer py-2 text-xs font-medium">Tùy chọn khác</summary>
              <div className="flex items-start space-x-2 pt-2">
                <Checkbox
                  id="is-test-group"
                  checked={isTest}
                  onCheckedChange={(checked) => setIsTest(!!checked)}
                  className="mt-0.5"
                />
                <div className="grid gap-0.5 leading-none">
                  <Label
                    htmlFor="is-test-group"
                    className="text-xs font-medium cursor-pointer"
                  >
                    Đánh dấu đây là nhóm thử nghiệm (Test group)
                  </Label>
                  <p className="text-[11px] text-muted-foreground">
                    Nhóm thử nghiệm sẽ được gom ở cuối trang và tách biệt khỏi các
                    nhóm chính thức.
                  </p>
                </div>
              </div>
            </details>

            <DialogFooter className="gap-2 pt-2 sm:gap-0">
              <Button
                variant="outline"
                type="button"
                onClick={() => setOpen(false)}
              >
                Hủy
              </Button>
              <Button
                disabled={
                  busy ||
                  (kind === "sports" && !sport) ||
                  name.trim().length < 2
                }
                type="submit"
              >
                {busy ? "Đang tạo…" : "Tạo nhóm"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog Phân Quyền Đồng Quản Lý */}
      <Dialog
        open={!!selectedGroupForManagers}
        onOpenChange={(isOpen) => !isOpen && setSelectedGroupForManagers(null)}
      >
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-primary" />
              Đồng quản lý: {selectedGroupForManagers?.name}
            </DialogTitle>
            <DialogDescription>
              Thêm tài khoản đồng quản lý để cùng quản lý trận đấu và điểm danh.
            </DialogDescription>
          </DialogHeader>

          {/* Thông tin Chủ nhóm (Owner) */}
          <div className="p-3.5 rounded-lg border bg-amber-500/10 border-amber-500/30">
            <div className="flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2 font-semibold text-sm text-foreground flex-wrap">
                  <span className="text-base">👑</span>
                  <span>
                    {selectedGroupForManagers?.ownerDisplayName ||
                      coManagers.find((m) => m.isOwner)?.displayName ||
                      "Chủ nhóm"}
                  </span>
                  <Badge
                    variant="outline"
                    className="shrink-0 whitespace-nowrap text-xs border-amber-500/40 text-amber-600 dark:text-amber-400 bg-amber-500/10 font-medium"
                  >
                    Chủ nhóm (Owner)
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  {selectedGroupForManagers?.ownerEmail ||
                    coManagers.find((m) => m.isOwner)?.email ||
                    "Chưa có email"}
                </p>
              </div>
              <span className="text-xs text-muted-foreground italic">
                Người tạo nhóm
              </span>
            </div>
          </div>

          <form onSubmit={handleAddCoManager} className="space-y-2.5 pt-2">
            <Label htmlFor="manager-email">Thêm đồng quản lý mới</Label>
            <div className="flex gap-2">
              <Input
                id="manager-email"
                type="email"
                placeholder="Nhập email tài khoản cần thêm..."
                value={newManagerEmail}
                onChange={(e) => setNewManagerEmail(e.target.value)}
                required
              />
              <Button
                type="submit"
                disabled={addingManager || !newManagerEmail.trim()}
                className="gap-1.5 shrink-0"
              >
                {addingManager ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <>
                    <UserPlus className="h-4 w-4" />
                    <span>Thêm</span>
                  </>
                )}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Đồng quản lý có toàn quyền tạo trận, chốt danh sách và điểm danh
              trận đấu cùng chủ nhóm.
            </p>
          </form>

          <div className="border-t pt-3 mt-1">
            <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
              Danh sách Đồng quản lý (
              {
                coManagers.filter(
                  (m) =>
                    !m.isOwner && m.uid !== selectedGroupForManagers?.ownerUid,
                ).length
              }
              )
            </h4>
            {loadingManagers ? (
              <div className="flex justify-center p-4">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : coManagers.filter(
                (m) =>
                  !m.isOwner && m.uid !== selectedGroupForManagers?.ownerUid,
              ).length === 0 ? (
              <p className="text-xs text-muted-foreground text-center py-3 bg-muted/30 rounded-md">
                Chưa có đồng quản lý nào.
              </p>
            ) : (
              <div className="space-y-2 max-h-[200px] overflow-y-auto">
                {coManagers
                  .filter(
                    (m) =>
                      !m.isOwner &&
                      m.uid !== selectedGroupForManagers?.ownerUid,
                  )
                  .map((m) => (
                    <div
                      key={m.uid}
                      className="flex items-center justify-between p-2.5 rounded-md bg-muted/50 text-sm"
                    >
                      <div>
                        <p className="font-medium text-foreground">
                          {m.displayName || m.email}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {m.email} · Đồng quản lý
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 text-muted-foreground hover:text-destructive"
                        onClick={() => handleRemoveCoManager(m.uid)}
                        title="Gỡ quyền đồng quản lý"
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Dialog Sửa Nhóm */}
      <Dialog
        open={!!editGroup}
        onOpenChange={(isOpen) => !isOpen && setEditGroup(null)}
      >
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Chỉnh sửa thông tin nhóm</DialogTitle>
            <DialogDescription>
              Cập nhật tên hiển thị, bộ môn hoặc kiểm tra đường dẫn URL hiện tại
              của nhóm.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div>
              <Label htmlFor="edit-name">Tên nhóm</Label>
              <Input
                id="edit-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder="VD: Cầu Lông Zigvy"
              />
            </div>

            {groupKindOf(editGroup) === "sports" && (
              <div>
                <Label htmlFor="edit-sport">Môn thể thao</Label>
                <Select
                  value={editSport}
                  onValueChange={(val: any) => setEditSport(val)}
                >
                  <SelectTrigger id="edit-sport">
                    <SelectValue placeholder="Chọn môn" />
                  </SelectTrigger>
                  <SelectContent>
                    {GROUP_SPORTS.map((s) => (
                      <SelectItem key={s} value={s}>
                        <span className="flex items-center gap-1.5">
                          <span>{SPORT_ICONS[s]}</span>
                          <span>{SPORT_LABELS[s] || s}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="p-3 bg-muted/40 rounded-lg space-y-1.5 text-xs">
              <span className="font-semibold text-foreground">
                Đường dẫn nhóm (Path ID):
              </span>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  value={`/g/${editGroup?.id}`}
                  className="h-8 font-mono text-xs bg-background"
                />
                <Button
                  variant="outline"
                  size="icon"
                  className="h-8 w-8 shrink-0"
                  title="Sao chép đường dẫn"
                  onClick={() => {
                    navigator.clipboard.writeText(
                      `${window.location.origin}/g/${editGroup?.id}`,
                    );
                    toast({ title: "Đã sao chép đường link nhóm" });
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
              <p className="text-muted-foreground text-[11px]">
                Đường dẫn này được dùng cho các link công khai, bảng xếp hạng và
                điểm danh của nhóm.
              </p>
            </div>

            <div className="flex items-start space-x-2 pt-2 border-t">
              <Checkbox
                id="edit-is-test-group"
                checked={editIsTest}
                onCheckedChange={(checked) => setEditIsTest(!!checked)}
                className="mt-0.5"
              />
              <div className="grid gap-0.5 leading-none">
                <Label
                  htmlFor="edit-is-test-group"
                  className="text-xs font-medium cursor-pointer"
                >
                  Đánh dấu là nhóm thử nghiệm (Test group)
                </Label>
                <p className="text-[11px] text-muted-foreground">
                  Xếp vào mục nhóm thử nghiệm ở cuối trang để tránh nhầm lẫn với
                  các nhóm hoạt động thực tế.
                </p>
              </div>
            </div>
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="outline"
              onClick={() => setEditGroup(null)}
              disabled={savingEdit}
            >
              Hủy
            </Button>
            <Button
              onClick={handleSaveEditGroup}
              disabled={
                savingEdit ||
                !editName.trim() ||
                (groupKindOf(editGroup) === "sports" && !editSport)
              }
            >
              {savingEdit ? (
                <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
              ) : null}
              Lưu thay đổi
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog Đối soát Hoàn tiền Toàn nền tảng (Platform Owner) */}
      <Dialog open={settlementOpen} onOpenChange={setSettlementOpen}>
        <DialogContent className="max-w-5xl w-[95vw] max-h-[88vh] grid-cols-[minmax(0,1fr)] overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <CreditCard className="h-5 w-5 text-emerald-600" />
              <DialogTitle>
                {settlementData?.isSuperAdmin
                  ? "Đối soát Hoàn tiền Nền tảng (Platform Owner)"
                  : "Đối soát & Theo dõi Hoàn tiền (Quản lý nhóm)"}
              </DialogTitle>
            </div>
            <DialogDescription>
              {settlementData?.isSuperAdmin
                ? "Quản lý tổng tiền sân PayOS đã thu từ các nhóm và hoàn trả lại tiền cho người quản lý từng nhóm."
                : "Theo dõi tiền bạn đã ứng đang đợi Super Admin hoàn lại, và các khoản cần hoàn tiền cho thành viên trong các nhóm bạn quản lý."}
            </DialogDescription>
          </DialogHeader>

          {settlementLoading ? (
            <div className="flex items-center justify-center p-12">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          ) : settlementData ? (
            <Tabs
              value={settlementTab}
              onValueChange={(v: any) => {
                setSettlementTab(v);
                if (v === "history") fetchSettlementHistory();
              }}
              className="w-full"
            >
              <TabsList
                className={`grid mb-3 h-auto [&>button]:whitespace-normal [&>button]:text-xs sm:[&>button]:text-sm ${
                  settlementData.isSuperAdmin
                    ? "grid-cols-2 sm:grid-cols-4"
                    : "grid-cols-3"
                }`}
              >
                <TabsTrigger value="pending">
                  Chờ hoàn tiền (
                  {settlementData?.summary?.pendingMatchesCount || 0})
                </TabsTrigger>
                {settlementData.isSuperAdmin ? (
                  <TabsTrigger value="owner">
                    Tôi ứng &amp; Auto-paid (
                    {settlementData?.ownerReconciliation?.summary
                      ?.frontedMatchesCount || 0}
                    )
                  </TabsTrigger>
                ) : null}
                <TabsTrigger value="history" className="gap-1.5">
                  <History className="h-3.5 w-3.5" />
                  Lịch sử đã hoàn ({settlementHistory?.length || 0})
                </TabsTrigger>
                <TabsTrigger value="payos" className="gap-1.5">
                  <CreditCard className="h-3.5 w-3.5" />
                  Giao dịch PayOS
                </TabsTrigger>
              </TabsList>

              <TabsContent value="pending" className="space-y-4 py-1 mt-0">
                {/* Summary & Liquidity Reconciliation */}
                {settlementData.isSuperAdmin ? (
                  (() => {
                    const pendingMatchesAll = (settlementData.groups || []).flatMap((g: any) =>
                      (g.pendingMatches || []).filter((m: any) => !m.isOwnerPayer)
                    );

                    const totalGrossAmount = Math.round(
                      typeof settlementData.summary?.totalGrossAmount === "number"
                        ? settlementData.summary.totalGrossAmount
                        : pendingMatchesAll.reduce((s: number, m: any) => s + (Number(m.grossAmount ?? m.totalAmount) || 0), 0)
                    );

                    // Prefer money that really entered the bank via PayOS.
                    const totalCollectedAmount = Math.round(
                      typeof settlementData.summary?.totalPayosCollectedAmount === "number"
                        ? settlementData.summary.totalPayosCollectedAmount
                        : typeof settlementData.summary?.totalCollectedAmount === "number"
                        ? settlementData.summary.totalCollectedAmount
                        : pendingMatchesAll.reduce((s: number, m: any) => s + (Number(m.collectedAmount) || 0), 0)
                    );

                    const totalUncollectedAmount = Math.round(
                      typeof settlementData.summary?.totalUncollectedAmount === "number"
                        ? settlementData.summary.totalUncollectedAmount
                        : pendingMatchesAll.reduce(
                            (s: number, m: any) => s + Math.max(0, (Number(m.totalShareAmount ?? m.grossAmount ?? m.totalAmount) || 0) - (Number(m.collectedAmount) || 0)),
                            0
                          )
                    );

                    const totalPendingAmount = Math.round(settlementData.summary?.totalPendingAmount || 0);
                    const uncollectedMatchesCount = pendingMatchesAll.filter((m: any) => !m.isFullyCollected).length;

                    const numericBankBalance = Math.round(serverBalance ?? 0);
                    const hasEnteredBalance = serverBalance !== null;
                    const balanceDraftDirty =
                      (balanceDraft ? Number(balanceDraft) : null) !== serverBalance;
                    const draftComparisonDiff =
                      hasEnteredBalance && balanceDraftDirty && balanceDraft
                        ? Math.round(Number(balanceDraft) - numericBankBalance)
                        : null;
                    const bankLedger: BankLedgerEntry[] = Array.isArray(settlementData.bankLedger)
                      ? settlementData.bankLedger
                      : [];
                    const bankAnchorSummary: BankAnchorSummary | null =
                      settlementData.bankAnchorSummary || null;
                    const balanceDiff = Math.round(numericBankBalance - totalPendingAmount);
                    const isSufficient = balanceDiff >= 0;

                    return (
                      <div className="space-y-3">
                        {/* 4 Summary Cards */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          <Card className="p-3 bg-muted/30 border shadow-xs space-y-1">
                            <p className="text-[11px] font-medium text-muted-foreground">
                              Tổng chi phí sân:
                            </p>
                            <p className="text-base sm:text-lg font-bold text-foreground">
                              {formatVnd(totalGrossAmount)}
                            </p>
                            <p className="text-[10px] text-muted-foreground">
                              {settlementData.summary?.pendingMatchesCount || 0} trận chờ hoàn
                            </p>
                          </Card>

                          <Card className="p-3 bg-emerald-500/10 border-emerald-500/20 shadow-xs space-y-1">
                            <p className="text-[11px] font-medium text-emerald-800 dark:text-emerald-300">
                              Đã thu PayOS:
                            </p>
                            <p className="text-base sm:text-lg font-bold text-emerald-700 dark:text-emerald-400">
                              {formatVnd(totalCollectedAmount)}
                            </p>
                            <p className="text-[10px] text-emerald-700/80 dark:text-emerald-400/80">
                              Đã vào tài khoản
                            </p>
                          </Card>

                          <Card className="p-3 bg-amber-500/10 border-amber-500/20 shadow-xs space-y-1">
                            <p className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                              Tổng chưa thu:
                            </p>
                            <p className="text-base sm:text-lg font-bold text-amber-700 dark:text-amber-400">
                              {formatVnd(totalUncollectedAmount)}
                            </p>
                            <p className="text-[10px] text-amber-700/80 dark:text-amber-400/80">
                              {uncollectedMatchesCount} trận chưa thu đủ
                            </p>
                          </Card>

                          <Card className="p-3 bg-blue-500/10 border-blue-500/20 shadow-xs space-y-1">
                            <p className="text-[11px] font-medium text-blue-800 dark:text-blue-300">
                              Cần hoàn ứng sân:
                            </p>
                            <p className="text-base sm:text-lg font-bold text-blue-700 dark:text-blue-400">
                              {formatVnd(totalPendingAmount)}
                            </p>
                            <p className="text-[10px] text-blue-700/80 dark:text-blue-400/80">
                              {settlementData.summary?.pendingGroupsCount || 0} nhóm chờ hoàn
                            </p>
                          </Card>
                        </div>

                        {/* Bank Reconciliation & Liquidity Check Card */}
                        <Card className="p-3.5 border rounded-xl bg-gradient-to-br from-background to-muted/30 shadow-xs space-y-3">
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b pb-2.5">
                            <div className="flex items-start gap-2 min-w-0 flex-1">
                              <div className="p-1.5 rounded-lg bg-primary/10 text-primary shrink-0">
                                <Wallet className="h-4 w-4" />
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  <h4 className="text-xs font-bold text-foreground">
                                    Đối soát số dư thực tế trong App Ngân Hàng
                                  </h4>
                                  {savingBalance ? (
                                    <span className="text-[10px] text-muted-foreground flex items-center gap-1">
                                      <Loader2 className="h-3 w-3 animate-spin text-primary" />
                                      Đang lưu DB...
                                    </span>
                                  ) : balanceSavedAt ? (
                                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5 font-medium">
                                      <Check className="h-3 w-3" />
                                      Đã lưu Cloud DB
                                    </span>
                                  ) : null}
                                  {balanceAutoUpdatedAt && formatBalanceTime(balanceAutoUpdatedAt) ? (
                                    <span className="text-[10px] text-muted-foreground">
                                      Tự cập nhật lúc {formatBalanceTime(balanceAutoUpdatedAt)}
                                    </span>
                                  ) : null}
                                </div>
                                <p className="text-[11px] text-muted-foreground">
                                  Nhập số dư hiện có trong app để kiểm tra xem có đủ tiền hoàn ứng sân hay không.
                                </p>
                                <p className="text-[10px] text-muted-foreground/80">
                                  Tự cộng khi có thanh toán PayOS, tự trừ khi Super Admin hoàn tiền.
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 w-full sm:w-auto sm:shrink-0">
                              <div className="relative flex-1 sm:flex-none sm:w-64">
                                <Input
                                  type="text"
                                  inputMode="numeric"
                                  placeholder="VD: 5.000.000"
                                  value={
                                    balanceDraft
                                      ? Number(balanceDraft).toLocaleString("vi-VN")
                                      : ""
                                  }
                                  onChange={(e) => handleActualBalanceChange(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") saveBalanceToDb(balanceDraft);
                                  }}
                                  className={`h-8 text-xs font-mono font-semibold tabular-nums ${
                                    balanceDraft || serverBalance !== null ? "pr-16" : "pr-11"
                                  }`}
                                />
                                <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
                                  <span className="text-[11px] font-semibold text-muted-foreground select-none pointer-events-none">
                                    VND
                                  </span>
                                  {(balanceDraft || serverBalance !== null) && (
                                    <button
                                      type="button"
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => {
                                        setBalanceDraft("");
                                        saveBalanceToDb("");
                                      }}
                                      className="text-muted-foreground hover:text-foreground"
                                      title="Xóa"
                                    >
                                      <X className="h-3.5 w-3.5" />
                                    </button>
                                  )}
                                </div>
                              </div>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-8 text-xs px-2.5 shrink-0"
                                disabled={!balanceDraftDirty || savingBalance}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => saveBalanceToDb(balanceDraft)}
                              >
                                Lưu
                              </Button>
                            </div>
                          </div>

                          {/* Live comparison vs system balance before saving */}
                          {draftComparisonDiff !== null ? (
                            <div
                              className={`px-2.5 py-1.5 rounded-md border text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                                draftComparisonDiff === 0
                                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-200"
                                  : "bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200"
                              }`}
                            >
                              <span>
                                {draftComparisonDiff === 0
                                  ? "✓ Khớp 100% với số dư dự kiến trên app."
                                  : `⚠️ Lệch ${draftComparisonDiff > 0 ? "+" : "-"}${formatVnd(Math.abs(draftComparisonDiff))} so với dự kiến trên app (${formatVnd(numericBankBalance)}).`}
                              </span>
                              <span className="text-[10px] opacity-80">
                                Kiểm tra biến động bên dưới hoặc bấm &ldquo;Lưu&rdquo; để đặt mốc mới.
                              </span>
                            </div>
                          ) : null}

                          {/* Live Liquidity Status Banner */}
                          {hasEnteredBalance ? (
                            <div
                              className={`p-3 rounded-lg border text-xs space-y-1.5 animate-in fade-in ${
                                isSufficient
                                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-950 dark:text-emerald-100"
                                  : "bg-rose-500/10 border-rose-500/30 text-rose-950 dark:text-rose-100"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 flex-wrap font-semibold">
                                <div className="flex items-center gap-1.5">
                                  {isSufficient ? (
                                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                                  ) : (
                                    <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
                                  )}
                                  <span>
                                    {isSufficient
                                      ? "🟢 ĐỦ TIỀN HOÀN ỨNG (THANH KHOẢN AN TOÀN)"
                                      : "🔴 CẢNH BÁO: THIẾU TIỀN HOÀN ỨNG SÂN"}
                                  </span>
                                </div>
                                <Badge
                                  variant="outline"
                                  className={`text-[11px] font-bold ${
                                    isSufficient
                                      ? "border-emerald-500/50 text-emerald-700 bg-emerald-50 dark:bg-emerald-950/50"
                                      : "border-rose-500/50 text-rose-700 bg-rose-50 dark:bg-rose-950/50"
                                  }`}
                                >
                                  {isSufficient
                                    ? `Dư an toàn: +${formatVnd(balanceDiff)}`
                                    : `Thiếu hụt: -${formatVnd(Math.abs(balanceDiff))}`}
                                </Badge>
                              </div>

                              <p className="text-[11px] leading-relaxed opacity-90">
                                {isSufficient ? (
                                  <>
                                    Số dư ngân hàng hiện tại (<strong>{formatVnd(numericBankBalance)}</strong>) lớn hơn tổng số tiền cần chuyển hoàn ứng sân (<strong>{formatVnd(totalPendingAmount)}</strong>). Bạn hoàn toàn có thể yên tâm quét QR chuyển khoản hoàn tiền.
                                  </>
                                ) : (
                                  <>
                                    Số dư ngân hàng hiện tại (<strong>{formatVnd(numericBankBalance)}</strong>) <strong>không đủ</strong> để hoàn tiền ứng sân (<strong>{formatVnd(totalPendingAmount)}</strong>).
                                    {totalUncollectedAmount > 0 ? (
                                      <span className="block mt-1 text-amber-800 dark:text-amber-200">
                                        💡 <strong>Nguyên nhân chính:</strong> Hiện vẫn còn <strong>{formatVnd(totalUncollectedAmount)}</strong> tiền sân từ thành viên chưa thanh toán qua PayOS ({uncollectedMatchesCount} trận chưa thu đủ). Hãy nhắc thành viên thanh toán trước khi hoàn tiền.
                                      </span>
                                    ) : (
                                      <span className="block mt-1 text-rose-800 dark:text-rose-200">
                                        💡 Vui lòng nạp thêm tiền vào tài khoản ngân hàng trước khi xác nhận chuyển khoản hoàn ứng.
                                      </span>
                                    )}
                                  </>
                                )}
                              </p>
                            </div>
                          ) : (
                            <div className="p-2.5 rounded-lg border border-dashed bg-muted/20 text-center text-xs text-muted-foreground">
                              💡 <em>Mẹo: Hãy mở app ngân hàng, nhập số dư hiện tại vào ô trên để kiểm tra đối soát tự động.</em>
                            </div>
                          )}

                          {/* Bank balance ledger (latest entries) */}
                          <div className="border-t pt-2">
                            <button
                              type="button"
                              className="w-full flex items-center justify-between text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                              onClick={() => setShowBankLedger((v) => !v)}
                              aria-expanded={showBankLedger}
                            >
                              <span>Biến động số dư ({bankLedger.length})</span>
                              {showBankLedger ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </button>
                            {showBankLedger && (
                              <div className="mt-2 space-y-2 text-[11px]">
                                {bankAnchorSummary ? (
                                  <div className="p-2 rounded-md border bg-muted/30 text-[10px] text-muted-foreground flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                                    <span>
                                      Mốc nhập ({formatBalanceTime(bankAnchorSummary.anchorAt) || "gần nhất"}):{" "}
                                      <strong className="text-foreground">
                                        {formatVnd(bankAnchorSummary.anchorAmount)}
                                      </strong>
                                    </span>
                                    <span>+</span>
                                    <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                                      PayOS ({bankAnchorSummary.inCountSinceAnchor} GD): +
                                      {formatVnd(bankAnchorSummary.payosInSinceAnchor)}
                                    </span>
                                    <span>-</span>
                                    <span className="text-rose-700 dark:text-rose-400 font-medium">
                                      Hoàn ({bankAnchorSummary.outCountSinceAnchor} lần): -
                                      {formatVnd(bankAnchorSummary.settleOutSinceAnchor)}
                                    </span>
                                    <span>=</span>
                                    <span>
                                      Dự kiến:{" "}
                                      <strong className="text-foreground">
                                        {formatVnd(bankAnchorSummary.expectedBalance)}
                                      </strong>
                                    </span>
                                  </div>
                                ) : null}

                                <div className="divide-y divide-border/50">
                                  {bankLedger.length === 0 ? (
                                    <p className="py-2 text-center text-muted-foreground">
                                      Chưa có biến động nào.
                                    </p>
                                  ) : (
                                    bankLedger.map((entry) => {
                                      const amount = Math.round(Number(entry.amount) || 0);
                                      const delta =
                                        typeof entry.delta === "number"
                                          ? Math.round(entry.delta)
                                          : entry.type === "out"
                                            ? -amount
                                            : amount;
                                      const typeLabel =
                                        entry.type === "in"
                                          ? "+ Tiền vào"
                                          : entry.type === "out"
                                            ? "- Hoàn tiền"
                                            : "Nhập tay";
                                      const contextParts = [
                                        entry.memberName || null,
                                        entry.groupName || null,
                                        entry.orderCode ? `#${entry.orderCode}` : null,
                                      ].filter(Boolean);
                                      const hasBeforeAfter =
                                        entry.balanceBefore != null &&
                                        entry.balanceAfter != null &&
                                        entry.type !== "set";

                                      return (
                                        <div
                                          key={entry.id}
                                          className="flex items-start justify-between gap-2 py-1.5"
                                        >
                                          <div className="min-w-0">
                                            <p className="font-medium text-foreground">
                                              {typeLabel}
                                              <span className="ml-1.5 font-normal text-muted-foreground">
                                                {formatBalanceTime(entry.createdAt)}
                                              </span>
                                            </p>
                                            {contextParts.length > 0 ? (
                                              <p className="text-muted-foreground truncate">
                                                {contextParts.join(" · ")}
                                              </p>
                                            ) : entry.note ? (
                                              <p className="text-muted-foreground truncate">
                                                {entry.note}
                                              </p>
                                            ) : null}
                                          </div>
                                          <div className="shrink-0 text-right font-mono">
                                            <span
                                              className={`font-semibold block ${
                                                delta > 0
                                                  ? "text-emerald-600 dark:text-emerald-400"
                                                  : delta < 0
                                                    ? "text-rose-600 dark:text-rose-400"
                                                    : "text-muted-foreground"
                                              }`}
                                            >
                                              {entry.type === "set"
                                                ? `= ${formatVnd(amount)}`
                                                : `${delta > 0 ? "+" : delta < 0 ? "-" : ""}${formatVnd(Math.abs(delta))}`}
                                            </span>
                                            {hasBeforeAfter ? (
                                              <span className="text-[10px] text-muted-foreground block">
                                                {Number(entry.balanceBefore).toLocaleString("vi-VN")} →{" "}
                                                {Number(entry.balanceAfter).toLocaleString("vi-VN")}
                                              </span>
                                            ) : null}
                                          </div>
                                        </div>
                                      );
                                    })
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        </Card>
                      </div>
                    );
                  })()
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <Card className="p-3 bg-amber-500/10 border-amber-500/20 shadow-xs">
                      <p className="text-xs text-muted-foreground">
                        Tiền đợi Super Admin hoàn lại:
                      </p>
                      <p className="text-xl font-bold text-amber-700 dark:text-amber-400">
                        {formatVnd(settlementData.summary?.waitingForSuperAdminAmount || 0)}
                      </p>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        {settlementData.summary?.waitingForSuperAdminCount ||
                          0}{" "}
                        trận bạn tự ứng
                      </p>
                    </Card>
                    <Card className="p-3 bg-emerald-500/10 border-emerald-500/20 shadow-xs">
                      <p className="text-xs text-muted-foreground">
                        Tiền cần hoàn cho thành viên:
                      </p>
                      <p className="text-xl font-bold text-emerald-700 dark:text-emerald-400">
                        {settlementData.summary?.totalPendingAmount?.toLocaleString() ||
                          0}{" "}
                        VND
                      </p>
                      <p className="text-[11px] text-muted-foreground mt-0.5">
                        {settlementData.summary?.pendingMatchesCount || 0}{" "}
                        trận trong nhóm bạn quản lý
                      </p>
                    </Card>
                    <Card className="p-3 bg-muted/40 shadow-xs">
                      <p className="text-xs text-muted-foreground">
                        Nhóm bạn quản lý:
                      </p>
                      <p className="text-xl font-bold text-foreground">
                        {settlementData.groups?.length || 0} nhóm
                      </p>
                    </Card>
                  </div>
                )}

                {/* Action: Clear Historical Backlog (Super Admin only) */}
                {settlementData.isSuperAdmin && (
                  <div className="flex items-center justify-between p-3 border rounded-lg bg-muted/20">
                    <div className="space-y-0.5">
                      <p className="text-xs font-semibold text-foreground">
                        Dọn dẹp các trận đấu cũ
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Đánh dấu tất cả các trận đấu trước hôm nay ở mọi nhóm là
                        đã hoàn tất đối soát.
                      </p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={handleSettleAllPast}
                      disabled={settlingAllPast}
                      className="shrink-0 text-xs gap-1.5"
                    >
                      {settlingAllPast ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      )}
                      Hoàn tiền nhanh các trận cũ
                    </Button>
                  </div>
                )}

                {/* Waiting for Super Admin List (For Managers) */}
                {!settlementData.isSuperAdmin &&
                  (settlementData.waitingForSuperAdmin?.length > 0 ? (
                    <div className="border border-amber-300 dark:border-amber-800 rounded-lg p-4 bg-amber-50/20 dark:bg-amber-950/20 space-y-3">
                      <div className="flex items-center justify-between border-b border-amber-200 dark:border-amber-900 pb-2">
                        <div>
                          <h4 className="font-bold text-sm text-foreground flex items-center gap-1.5">
                            ⏳ Tiền bạn đã ứng đang đợi Super Admin hoàn lại
                          </h4>
                          <p className="text-xs text-muted-foreground">
                            Các trận bạn đứng ra ứng tiền sân ở các nhóm, tiền
                            thu qua PayOS đang chờ Super Admin chuyển hoàn cho
                            bạn.
                          </p>
                        </div>
                        <span className="text-sm font-bold text-amber-700 dark:text-amber-400">
                          {settlementData.summary?.waitingForSuperAdminAmount?.toLocaleString()}{" "}
                          VND
                        </span>
                      </div>

                      <div className="divide-y divide-amber-200/50 dark:divide-amber-900/50">
                        {settlementData.waitingForSuperAdmin.map((m: any) => (
                          <div
                            key={m.id}
                            className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                          >
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <Badge
                                variant="outline"
                                className="text-[10px] bg-background"
                              >
                                {m.groupName}
                              </Badge>
                              <span className="font-semibold text-foreground">
                                📅{" "}
                                {m.date
                                  ? new Date(m.date).toLocaleDateString(
                                      "vi-VN",
                                      {
                                        weekday: "short",
                                        day: "2-digit",
                                        month: "2-digit",
                                        year: "numeric",
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      },
                                    )
                                  : "Trận đấu"}
                              </span>
                              {m.venueName && (
                                <span className="text-muted-foreground">
                                  • {m.venueName}
                                </span>
                              )}
                              {m.isFullyCollected ? (
                                <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                  Đã thu đủ qua PayOS (
                                  {m.collectedAmount?.toLocaleString()}đ)
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                                  Mới thu {m.collectedAmount?.toLocaleString()}{" "}
                                  / {m.totalAmount?.toLocaleString()}đ
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2">
                              <strong className="text-amber-600 dark:text-amber-400 font-bold">
                                {m.totalAmount?.toLocaleString()} VND
                              </strong>
                              <span className="text-[10px] text-amber-800 dark:text-amber-300 bg-amber-100 dark:bg-amber-900/40 px-2 py-0.5 rounded font-medium">
                                Chờ Super Admin chuyển khoản
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : !settlementData.isSuperAdmin ? (
                    <div className="p-3 text-xs text-muted-foreground rounded-lg border border-dashed bg-muted/10 space-y-1">
                      <p className="text-center font-medium">
                        🎉 Bạn hiện không có trận nào tự ứng tiền đang chờ Super
                        Admin hoàn lại.
                      </p>
                      <p className="text-[11px] text-center text-muted-foreground/80">
                        💡 Mẹo: Nếu bạn có ứng tiền sân ở các nhóm, hãy vào mục{" "}
                        <strong>&ldquo;Thành viên&rdquo;</strong> của nhóm đó và
                        bấm{" "}
                        <strong>&ldquo;⭐ Tôi là thành viên này&rdquo;</strong>{" "}
                        để hệ thống tự động nhận diện và tính tiền hoàn cho bạn
                        tại đây!
                      </p>
                    </div>
                  ) : null)}

                {/* Groups List */}
                {(() => {
                  const groupsWithPending = (settlementData.groups || []).filter(
                    (g: any) => g.pendingCount > 0,
                  );
                  const totalAnomalyMatches = groupsWithPending.reduce(
                    (count: number, g: any) => {
                      const regs = (g.pendingMatches || []).filter(
                        (m: any) => !m.isOwnerPayer,
                      );
                      return (
                        count +
                        regs.filter(
                          (m: any) => getMatchAnomalies(m, regs).length > 0,
                        ).length
                      );
                    },
                    0,
                  );
                  const visibleGroups = showOnlyAnomalies
                    ? groupsWithPending.filter((g: any) => {
                        const regs = (g.pendingMatches || []).filter(
                          (m: any) => !m.isOwnerPayer,
                        );
                        return regs.some(
                          (m: any) => getMatchAnomalies(m, regs).length > 0,
                        );
                      })
                    : groupsWithPending;

                  return (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground">
                      {settlementData.isSuperAdmin
                        ? "Danh sách nhóm cần đối soát:"
                        : "Các khoản cần hoàn tiền cho thành viên trong nhóm bạn quản lý:"}
                    </h3>
                    {settlementData.isSuperAdmin && totalAnomalyMatches > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant={showOnlyAnomalies ? "default" : "outline"}
                        className={`h-7 text-xs gap-1.5 ${
                          showOnlyAnomalies
                            ? "bg-amber-600 hover:bg-amber-700 text-white"
                            : "border-amber-300 text-amber-800 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300"
                        }`}
                        onClick={() => setShowOnlyAnomalies((v) => !v)}
                      >
                        <AlertTriangle className="h-3.5 w-3.5" />
                        {showOnlyAnomalies
                          ? `Đang lọc bất thường (${totalAnomalyMatches}) · Bỏ lọc`
                          : `Có ${totalAnomalyMatches} trận có dấu hiệu bất thường`}
                      </Button>
                    ) : null}
                  </div>
                  {groupsWithPending.length === 0 ? (
                    <div className="text-center p-6 text-xs text-muted-foreground border border-dashed rounded-lg space-y-2">
                      <p>
                        🎉 Tuyệt vời! Hiện không có trận nào của thành viên cần
                        hoàn tiền sân.
                      </p>
                      {settlementData.isSuperAdmin &&
                      (settlementData.ownerReconciliation?.summary
                        ?.frontedMatchesCount || 0) > 0 ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-auto min-h-10 max-w-full whitespace-normal py-1 text-xs text-purple-700 border-purple-300"
                          onClick={() => setSettlementTab("owner")}
                        >
                          Xem{" "}
                          {
                            settlementData.ownerReconciliation.summary
                              .frontedMatchesCount
                          }{" "}
                          trận bạn tự ứng ở tab Tôi ứng &amp; Auto-paid →
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    visibleGroups.map((item: any) => {
                        const payerGroups =
                          item.payerGroups ||
                          (() => {
                            const map = new Map();
                            (item.pendingMatches || []).forEach((m: any) => {
                              const key =
                                m.paidByMemberId || `mgr_${item.groupId}`;
                              if (!map.has(key)) {
                                map.set(key, {
                                  payerId: m.paidByMemberId || null,
                                  payerName:
                                    m.paidByMemberName ||
                                    item.managerName ||
                                    "Quản lý nhóm",
                                  isManager:
                                    m.isManagerPayer ?? !m.paidByMemberId,
                                  totalAmount: 0,
                                  matches: [],
                                });
                              }
                              const g = map.get(key);
                              g.totalAmount += Number(m.totalAmount) || 0;
                              g.matches.push(m);
                            });
                            return Array.from(map.values());
                          })();

                        const regularMatchesInGroup = (
                          item.pendingMatches || []
                        ).filter((m: any) => !m.isOwnerPayer);

                        return (
                          <Card
                            key={item.groupId}
                            className="p-4 space-y-3.5 shadow-xs"
                          >
                            {/* Group Header */}
                            {(() => {
                              const fullyCollectedMatchesInGroup =
                                regularMatchesInGroup.filter((m: any) =>
                                  isMatchSafeForAutoPayout(
                                    m,
                                    regularMatchesInGroup,
                                  ),
                                );
                              const fullyCollectedAmountInGroup =
                                fullyCollectedMatchesInGroup.reduce(
                                  (sum: number, m: any) =>
                                    sum +
                                    (Number(
                                      m.netPayoutAmount ?? m.totalAmount,
                                    ) || 0),
                                  0,
                                );
                              const selectedMatchesInGroup =
                                regularMatchesInGroup.filter((m: any) =>
                                  selectedMatchIds.has(m.id),
                                );
                              const selectedAmountInGroup =
                                selectedMatchesInGroup.reduce(
                                  (sum: number, m: any) =>
                                    sum +
                                    (Number(
                                      m.netPayoutAmount ?? m.totalAmount,
                                    ) || 0),
                                  0,
                                );
                              const isAllGroupSelected =
                                regularMatchesInGroup.length > 0 &&
                                regularMatchesInGroup.every((m: any) =>
                                  selectedMatchIds.has(m.id),
                                );

                              return (
                                <>
                                  <div className="flex flex-wrap items-start justify-between gap-2 border-b pb-2">
                                    <div>
                                      <h4 className="font-bold text-base text-foreground">
                                        {item.groupName}
                                      </h4>
                                      <p className="text-xs text-muted-foreground">
                                        Quản lý nhóm:{" "}
                                        <strong>{item.managerName}</strong>{" "}
                                        {item.managerEmail
                                          ? `(${item.managerEmail})`
                                          : ""}
                                      </p>
                                    </div>
                                    <div className="text-right flex items-center gap-2 flex-wrap">
                                      <div className="text-right">
                                        <span className="text-sm font-bold text-emerald-600 dark:text-emerald-400 block">
                                          {item.pendingAmount?.toLocaleString()}{" "}
                                          VND
                                        </span>
                                        <span className="text-xs text-muted-foreground">
                                          {item.pendingCount} trận chờ hoàn
                                        </span>
                                      </div>
                                      {regularMatchesInGroup.length > 0 && (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          className="h-7 text-xs text-muted-foreground hover:text-foreground px-2"
                                          onClick={() =>
                                            toggleGroupMatchesSelection(item)
                                          }
                                        >
                                          {isAllGroupSelected
                                            ? "Bỏ chọn nhóm"
                                            : "Chọn cả nhóm"}
                                        </Button>
                                      )}
                                      {fullyCollectedMatchesInGroup.length >
                                        0 && (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          className="h-7 text-xs text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border-emerald-400 bg-emerald-500/10 gap-1 font-semibold"
                                          onClick={() =>
                                            openSelectedMatchesQr(
                                              item,
                                              fullyCollectedMatchesInGroup,
                                            )
                                          }
                                          title={`Mở QR hoàn tiền cho ${fullyCollectedMatchesInGroup.length} trận đã thu đủ 100% tiền`}
                                        >
                                          ⚡ Hoàn{" "}
                                          {fullyCollectedMatchesInGroup.length}{" "}
                                          trận đã thu đủ (
                                          {fullyCollectedAmountInGroup.toLocaleString()}
                                          đ)
                                        </Button>
                                      )}
                                      {payerGroups.filter(
                                        (pg: any) => !pg.isOwner,
                                      ).length > 0 && (
                                        <Button
                                          size="sm"
                                          variant="outline"
                                          className="h-7 text-xs text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 gap-1"
                                          disabled={
                                            batchSettlingGid === item.groupId
                                          }
                                          onClick={() => openGroupQr(item)}
                                        >
                                          {batchSettlingGid === item.groupId ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                                          ) : (
                                            <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                                          )}
                                          Hoàn tất cả nhóm
                                        </Button>
                                      )}
                                    </div>
                                  </div>

                                  {/* Floating / Sticky Selection Action Toolbar */}
                                  {selectedMatchesInGroup.length > 0 && (
                                    <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-primary/10 border border-primary/30 rounded-lg animate-in fade-in">
                                      <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                                        <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />
                                        <span>
                                          Đã chọn{" "}
                                          <strong>
                                            {selectedMatchesInGroup.length}
                                          </strong>{" "}
                                          trận · Tổng cần hoàn:{" "}
                                          <strong>
                                            {selectedAmountInGroup.toLocaleString()}{" "}
                                            VND
                                          </strong>
                                        </span>
                                      </div>
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <Button
                                          size="sm"
                                          className="h-7 text-xs bg-emerald-600 hover:bg-emerald-700 text-white gap-1.5 shadow-xs font-semibold"
                                          onClick={() =>
                                            openSelectedMatchesQr(
                                              item,
                                              selectedMatchesInGroup,
                                            )
                                          }
                                        >
                                          <QrCode className="h-3.5 w-3.5" />
                                          Quét QR & Xác nhận (
                                          {selectedMatchesInGroup.length} trận)
                                        </Button>
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          className="h-7 text-xs text-muted-foreground hover:text-foreground px-2"
                                          onClick={() => {
                                            setSelectedMatchIds((prev) => {
                                              const next = new Set(prev);
                                              selectedMatchesInGroup.forEach(
                                                (m: any) => next.delete(m.id),
                                              );
                                              return next;
                                            });
                                          }}
                                        >
                                          Bỏ chọn
                                        </Button>
                                      </div>
                                    </div>
                                  )}
                                </>
                              );
                            })()}

                            {/* Grouped by Member / Payer */}
                            {(() => {
                              const regularPayerGroups = payerGroups.filter(
                                (pg: any) => !pg.isOwner,
                              );
                              const ownerPayerGroups = payerGroups.filter(
                                (pg: any) => pg.isOwner,
                              );
                              const totalOwnerMatches = ownerPayerGroups.reduce(
                                (sum: number, pg: any) =>
                                  sum + (pg.matches?.length || 0),
                                0,
                              );

                              return (
                                <div className="space-y-3">
                                  {regularPayerGroups.length === 0 &&
                                  ownerPayerGroups.length > 0 ? (
                                    <div className="p-3 text-xs text-muted-foreground text-center rounded-lg border border-dashed bg-muted/10">
                                      🎉 Nhóm này không có trận nào của thành
                                      viên khác cần hoàn tiền.
                                    </div>
                                  ) : null}

                                  {/* 1. Regular Payers needing reimbursement */}
                                  {regularPayerGroups.map(
                                    (payerGroup: any, pIdx: number) => {
                                      const payerMatchesAll =
                                        payerGroup.matches?.filter(
                                          (m: any) => !m.isOwnerPayer,
                                        ) || [];
                                      const payerMatches = showOnlyAnomalies
                                        ? payerMatchesAll.filter(
                                            (m: any) =>
                                              getMatchAnomalies(
                                                m,
                                                regularMatchesInGroup,
                                              ).length > 0,
                                          )
                                        : payerMatchesAll;
                                      if (payerMatches.length === 0) return null;
                                      const allPayerSelected =
                                        payerMatches.length > 0 &&
                                        payerMatches.every((m: any) =>
                                          selectedMatchIds.has(m.id),
                                        );
                                      const somePayerSelected =
                                        payerMatches.some((m: any) =>
                                          selectedMatchIds.has(m.id),
                                        ) && !allPayerSelected;

                                      return (
                                        <div
                                          key={pIdx}
                                          className="rounded-lg border border-border/70 bg-muted/20 overflow-hidden"
                                        >
                                          {/* Payer Header */}
                                          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-muted/40 border-b">
                                            <div className="flex items-center gap-2 flex-wrap">
                                              <Checkbox
                                                checked={
                                                  allPayerSelected
                                                    ? true
                                                    : somePayerSelected
                                                      ? "indeterminate"
                                                      : false
                                                }
                                                onCheckedChange={() =>
                                                  togglePayerMatchesSelection(
                                                    payerMatches,
                                                  )
                                                }
                                                aria-label={`Chọn tất cả trận của ${payerGroup.payerName}`}
                                                className="h-4 w-4 rounded"
                                              />
                                              <Badge
                                                variant="outline"
                                                className={`text-xs px-2 py-0.5 font-medium ${
                                                  payerGroup.isManager
                                                    ? "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800"
                                                    : "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
                                                }`}
                                              >
                                                👤 Người ứng:{" "}
                                                {payerGroup.payerName}
                                                {payerGroup.isManager
                                                  ? " (Quản lý nhóm)"
                                                  : " (Thành viên)"}
                                              </Badge>
                                            </div>

                                            <div className="flex items-center gap-2 text-xs">
                                              <span className="text-muted-foreground">
                                                {payerGroup.matches?.length ||
                                                  0}{" "}
                                                trận:
                                              </span>
                                              <strong className="text-emerald-600 dark:text-emerald-400 font-bold">
                                                {payerGroup.totalAmount?.toLocaleString()}{" "}
                                                VND
                                              </strong>
                                              <Button
                                                size="sm"
                                                variant="outline"
                                                className="h-6 text-[11px] px-2 text-emerald-700 hover:text-emerald-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 gap-1 font-medium"
                                                disabled={
                                                  batchSettlingGid ===
                                                  item.groupId
                                                }
                                                onClick={() =>
                                                  openSelectedMatchesQr(
                                                    item,
                                                    payerMatches,
                                                  )
                                                }
                                              >
                                                <QrCode className="h-3 w-3 mr-0.5 text-emerald-600" />
                                                Đã hoàn tất cả (
                                                {payerGroup.matches?.length ||
                                                  0}{" "}
                                                trận)
                                              </Button>
                                            </div>
                                          </div>

                                          {/* Matches List for this Payer */}
                                          <div className="divide-y divide-border/50">
                                            {payerMatches.map(
                                              (match: any) => {
                                                const anomalies =
                                                  settlementData.isSuperAdmin
                                                    ? getMatchAnomalies(
                                                        match,
                                                        regularMatchesInGroup,
                                                      )
                                                    : [];
                                                const matchDate = match.date
                                                  ? new Date(match.date)
                                                  : null;
                                                const dateFormatted =
                                                  matchDate &&
                                                  !isNaN(matchDate.getTime())
                                                    ? matchDate.toLocaleDateString(
                                                        "vi-VN",
                                                        {
                                                          weekday: "short",
                                                          day: "2-digit",
                                                          month: "2-digit",
                                                          year: "numeric",
                                                          hour: "2-digit",
                                                          minute: "2-digit",
                                                        },
                                                      )
                                                    : match.date || "Trận đấu";

                                                return (
                                                  <div
                                                    key={match.id}
                                                    className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-muted/30 transition-colors"
                                                  >
                                                    <div className="flex items-center gap-2">
                                                      <Checkbox
                                                        checked={selectedMatchIds.has(
                                                          match.id,
                                                        )}
                                                        onCheckedChange={() =>
                                                          toggleMatchSelection(
                                                            match.id,
                                                          )
                                                        }
                                                        aria-label={`Chọn trận ${match.id}`}
                                                        className="h-4 w-4 rounded shrink-0"
                                                      />
                                                      <div className="flex items-center gap-1.5 flex-wrap">
                                                        <span className="font-semibold text-foreground">
                                                          📅 {dateFormatted}
                                                        </span>
                                                        {match.venueName && (
                                                          <span className="text-muted-foreground">
                                                            • {match.venueName}
                                                          </span>
                                                        )}
                                                        {/* Collection Progress Badge */}
                                                        {match.isFullyCollected &&
                                                        (match.manualCashAmount ||
                                                          0) === 0 ? (
                                                          <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800">
                                                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                                            Đã thu đủ PayOS (
                                                            {formatVnd(
                                                              match.payosCollectedAmount ??
                                                                match.collectedAmount ??
                                                                0,
                                                            )}
                                                            )
                                                          </span>
                                                        ) : match.isFullyCollected &&
                                                          (match.manualCashAmount ||
                                                            0) > 0 ? (
                                                          <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 text-amber-800 border border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800">
                                                            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                                                            PayOS:{" "}
                                                            {formatVnd(
                                                              match.payosCollectedAmount ||
                                                                0,
                                                            )}
                                                          </span>
                                                        ) : match.collectedAmount >
                                                          0 ? (
                                                          <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800">
                                                            <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                                                            Mới thu PayOS{" "}
                                                            {(
                                                              match.payosCollectedAmount ??
                                                              match.collectedAmount ??
                                                              0
                                                            ).toLocaleString(
                                                              "vi-VN",
                                                            )}{" "}
                                                            /{" "}
                                                            {match.totalAmount?.toLocaleString(
                                                              "vi-VN",
                                                            )}
                                                            đ (còn{" "}
                                                            {
                                                              match.pendingSharesCount
                                                            }{" "}
                                                            người)
                                                          </span>
                                                        ) : (
                                                          <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700">
                                                            <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
                                                            Chưa thu được tiền
                                                            (0đ)
                                                          </span>
                                                        )}

                                                        {anomalies.map((anomaly) => (
                                                          <span
                                                            key={anomaly.code}
                                                            title={anomaly.detail}
                                                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium border ${
                                                              anomaly.severity ===
                                                              "critical"
                                                                ? "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800"
                                                                : "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
                                                            }`}
                                                          >
                                                            <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                                                            {anomaly.label}
                                                          </span>
                                                        ))}
                                                      </div>
                                                    </div>

                                                    <div className="flex flex-col sm:items-end justify-center gap-1 shrink-0">
                                                      <div className="flex items-center gap-2">
                                                        {match.payerShareAmount >
                                                          0 &&
                                                          !match.payerSharePaid && (
                                                            <span className="text-[11px] text-muted-foreground line-through">
                                                              {(
                                                                match.grossAmount ??
                                                                match.totalAmount
                                                              )?.toLocaleString()}
                                                              đ
                                                            </span>
                                                          )}
                                                        <span className="font-bold text-emerald-600 dark:text-emerald-400">
                                                          {(
                                                            match.netPayoutAmount ??
                                                            match.totalAmount
                                                          )?.toLocaleString()}{" "}
                                                          VND
                                                        </span>
                                                      </div>
                                                      {match.payerShareAmount >
                                                        0 && (
                                                        <div className="text-[10px]">
                                                          {match.payerSharePaid ? (
                                                            <span className="text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 rounded border border-emerald-200 dark:border-emerald-800">
                                                              Phần người ứng:{" "}
                                                              {match.payerShareAmount?.toLocaleString()}
                                                              đ (Đã nộp PayOS)
                                                            </span>
                                                          ) : (
                                                            <span className="text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-1.5 py-0.5 rounded border border-amber-200 dark:border-amber-800">
                                                              Trừ phần người
                                                              ứng: -
                                                              {match.payerShareAmount?.toLocaleString()}
                                                              đ
                                                            </span>
                                                          )}
                                                        </div>
                                                      )}
                                                      <div className="flex items-center gap-1.5">
                                                        {(match.payoutRecipient ||
                                                          item.payoutRecipient)
                                                          ?.accountNumber && (
                                                          <Button
                                                            size="sm"
                                                            variant="outline"
                                                            className="h-6 text-[11px] px-2 text-primary hover:bg-primary/10 border-primary/30 gap-1 font-medium"
                                                            onClick={() =>
                                                              openSingleMatchQr(
                                                                item,
                                                                match,
                                                              )
                                                            }
                                                            title="Quét mã QR chuyển khoản đúng số tiền và nội dung cho trận này"
                                                          >
                                                            <QrCode className="h-3 w-3 text-primary" />
                                                            Quét QR
                                                          </Button>
                                                        )}
                                                        <Button
                                                          size="sm"
                                                          variant="outline"
                                                          className="h-6 text-[11px] px-2 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 font-medium"
                                                          disabled={
                                                            batchSettlingGid ===
                                                            item.groupId
                                                          }
                                                          onClick={() =>
                                                            openSingleMatchQr(
                                                              item,
                                                              match,
                                                            )
                                                          }
                                                        >
                                                          <Check className="h-3 w-3 mr-1" />
                                                          Đã hoàn (
                                                          {(
                                                            match.netPayoutAmount ??
                                                            match.totalAmount
                                                          )?.toLocaleString()}
                                                          đ)
                                                        </Button>
                                                      </div>
                                                    </div>
                                                  </div>
                                                );
                                              },
                                            )}
                                          </div>
                                        </div>
                                      );
                                    },
                                  )}

                                  {/* 2. Platform Owner Fronted Matches shortcut */}
                                  {ownerPayerGroups.length > 0 ? (
                                    <div className="pt-1.5 border-t border-dashed flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                      <span>
                                        Nhóm này còn{" "}
                                        <strong>{totalOwnerMatches}</strong>{" "}
                                        trận do bạn (Platform Owner) tự ứng.
                                      </span>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="h-6 text-[11px] text-purple-700 hover:text-purple-800 dark:text-purple-300 px-2"
                                        onClick={() => setSettlementTab("owner")}
                                      >
                                        Xem ở tab Tôi ứng &amp; Auto-paid →
                                      </Button>
                                    </div>
                                  ) : null}
                                </div>
                              );
                            })()}

                            {/* Recipient Account info */}
                            {(() => {
                              // Prefer the payer's own refund account; group payout is the legacy fallback.
                              const payerRecipients = payerGroups
                                .filter((pg) => !pg.isOwner)
                                .map((pg) => pg.payoutRecipient || pg.matches?.[0]?.payoutRecipient)
                                .filter((r) => r?.accountNumber);
                              const distinctAccounts = new Set(
                                payerRecipients.map((r) => r.accountNumber),
                              );
                              const groupRecipient =
                                payerRecipients[0] || item.payoutRecipient;
                              return (
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-muted/40 p-2.5 rounded-lg">
                              <div>
                                <span className="text-muted-foreground">
                                  Tài khoản nhận:{" "}
                                </span>
                                {distinctAccounts.size > 1 ? (
                                  <span className="text-amber-600 italic">
                                    Nhiều người ứng, mỗi người một tài khoản. Hãy hoàn theo từng người ứng.
                                  </span>
                                ) : groupRecipient?.accountNumber ? (
                                  <strong className="text-foreground">
                                    {groupRecipient.bankName} -{" "}
                                    {groupRecipient.accountNumber} (
                                    {groupRecipient.accountHolder})
                                  </strong>
                                ) : (
                                  <span className="text-amber-600 italic">
                                    Chưa cấu hình tài khoản nhận hoàn tiền
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                {distinctAccounts.size <= 1 &&
                                  groupRecipient?.accountNumber && (
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 text-xs gap-1"
                                    onClick={() => openGroupQr(item)}
                                  >
                                    <QrCode className="h-3.5 w-3.5 text-primary" />
                                    Xem VietQR tổng
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant="default"
                                  className="h-7 text-xs"
                                  disabled={
                                    batchSettlingGid === item.groupId ||
                                    item.pendingCount === 0
                                  }
                                  onClick={() => openGroupQr(item)}
                                >
                                  {batchSettlingGid === item.groupId ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                                  ) : null}
                                  Xác nhận đã chuyển tất cả ({item.pendingCount}
                                  )
                                </Button>
                              </div>
                            </div>
                              );
                            })()}
                          </Card>
                        );
                      })
                  )}
                </div>
                  );
                })()}
              </TabsContent>

              {settlementData.isSuperAdmin ? (
                <TabsContent value="owner" className="space-y-4 py-1 mt-0">
                  <OwnerReconciliationPanel
                    data={settlementData.ownerReconciliation}
                    settlingMatchId={settlingMatchId}
                    batchClosing={batchClosingOwner}
                    onCloseMatch={handleCloseOwnerMatch}
                    onCloseReadyMatches={handleCloseReadyOwnerMatches}
                  />
                </TabsContent>
              ) : null}

              <TabsContent value="history" className="space-y-4 py-1 mt-0">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-foreground">
                    Lịch sử các trận đã hoàn tiền đối soát:
                  </h3>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs text-muted-foreground"
                    onClick={fetchSettlementHistory}
                    disabled={historyLoading}
                  >
                    {historyLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                    ) : null}
                    Làm mới
                  </Button>
                </div>

                {historyLoading ? (
                  <div className="flex items-center justify-center p-8">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : settlementHistory.length === 0 ? (
                  <div className="p-8 text-center border border-dashed rounded-lg bg-muted/10 text-xs text-muted-foreground">
                    Chưa có lịch sử đối soát hoàn tiền nào được ghi nhận.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-1">
                    {settlementHistory.map((h: any) => {
                      const pDate = h.paidOutAt ? new Date(h.paidOutAt) : null;
                      const pDateStr =
                        pDate && !isNaN(pDate.getTime())
                          ? pDate.toLocaleDateString("vi-VN", {
                              day: "2-digit",
                              month: "2-digit",
                              year: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : "Không rõ";

                      return (
                        <div
                          key={h.id}
                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-lg border bg-card text-xs hover:bg-muted/20 transition-colors"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Badge
                                variant="outline"
                                className="text-[10px] bg-muted/50"
                              >
                                {h.groupName}
                              </Badge>
                              <span className="font-semibold text-foreground">
                                📅{" "}
                                {h.date
                                  ? new Date(h.date).toLocaleDateString(
                                      "vi-VN",
                                      {
                                        weekday: "short",
                                        day: "2-digit",
                                        month: "2-digit",
                                        year: "numeric",
                                      },
                                    )
                                  : "Trận đấu"}
                              </span>
                              {h.venueName && (
                                <span className="text-muted-foreground">
                                  • {h.venueName}
                                </span>
                              )}
                              {!settlementData?.isSuperAdmin &&
                                h.isRecipientCurrentUser && (
                                  <Badge
                                    variant="outline"
                                    className="text-[10px] font-medium border-amber-500/40 text-amber-700 dark:text-amber-400 bg-amber-500/10"
                                  >
                                    Super Admin đã hoàn cho bạn
                                  </Badge>
                                )}
                            </div>
                            <div className="flex items-center gap-2 text-muted-foreground flex-wrap text-[11px]">
                              <span>
                                👤 Người ứng:{" "}
                                <strong>
                                  {h.paidByMemberName ||
                                    h.recipientName ||
                                    h.paidByName ||
                                    "Không rõ"}
                                </strong>
                              </span>
                              {h.recipientName &&
                                h.recipientName !==
                                  (h.paidByMemberName || h.paidByName) && (
                                  <span>
                                    • Nhận: <strong>{h.recipientName}</strong>
                                  </span>
                                )}
                              <span>• Lúc: {pDateStr}</span>
                            </div>
                          </div>

                          <div className="text-left sm:text-right shrink-0">
                            <div className="font-bold text-emerald-600 dark:text-emerald-400 text-sm">
                              {(
                                h.netPayoutAmount ?? h.grossAmount
                              )?.toLocaleString()}{" "}
                              VND
                            </div>
                            {h.payerShareAmount > 0 && (
                              <div className="text-[10px] text-muted-foreground">
                                Tiền sân: {h.grossAmount?.toLocaleString()}đ |
                                Trừ phần ứng: -
                                {h.payerShareAmount?.toLocaleString()}đ
                              </div>
                            )}
                            {h.payoutNote && (
                              <p className="text-[10px] text-muted-foreground italic max-w-xs truncate">
                                {h.payoutNote}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </TabsContent>

              <TabsContent value="payos" forceMount className="py-1 mt-0 data-[state=inactive]:hidden">
                <PayosReconcilePanel
                  groups={groups
                    .filter((g) => settlementData.isSuperAdmin || ["owner", "manager", "admin"].includes(g.role))
                    .map((g) => ({ id: g.id, name: g.name }))}
                />
              </TabsContent>
            </Tabs>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Dialog Xem & Quét VietQR Hoàn tiền ứng sân (1 trận hoặc nhiều trận) */}
      <Dialog
        open={!!settlementQr}
        onOpenChange={(open) => !open && setSettlementQr(null)}
      >
        <DialogContent className="max-w-lg max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <QrCode className="h-5 w-5 text-emerald-600" />
              <DialogTitle>Quét mã VietQR chuyển tiền hoàn ứng</DialogTitle>
            </div>
            <DialogDescription>
              {settlementQr?.matches?.length === 1
                ? `Mã QR đã gắn sẵn đúng số tiền (${settlementQr?.amount?.toLocaleString()} VND) và nội dung chuyển khoản theo trận.`
                : `Mã QR gộp đã gắn sẵn đúng tổng số tiền (${settlementQr?.amount?.toLocaleString()} VND) cho ${settlementQr?.matches?.length || 0} trận.`}
            </DialogDescription>
          </DialogHeader>

          {settlementQr && (
            <div className="space-y-4">
              {settlementQr.recipient?.accountNumber &&
              settlementQr.recipient?.bankBin ? (
                <div className="flex flex-col items-center gap-3 p-4 bg-muted/20 border rounded-xl">
                  {/* Banner hướng dẫn: Quét là chuyển ngay */}
                  <div className="w-full text-center py-1.5 px-3 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 text-xs font-medium">
                    ✨ Quét bằng App Ngân Hàng: Tự động điền đúng người nhận, số
                    tiền & nội dung (không cần nhập tay).
                  </div>

                  {/* Cảnh báo nếu có trận chưa thu đủ hoặc có dấu hiệu bất thường */}
                  {(() => {
                    const uncollectedCount = settlementQr.matches.filter(
                      (m: any) => !m.isFullyCollected,
                    ).length;
                    const qrAnomalyItems = settlementQr.matches.flatMap(
                      (m: any) =>
                        getMatchAnomalies(m, settlementQr.matches).map((a) => ({
                          matchId: m.id,
                          detail: a.detail,
                          label: a.label,
                          severity: a.severity,
                        })),
                    );
                    if (uncollectedCount === 0 && qrAnomalyItems.length === 0) {
                      return null;
                    }
                    return (
                      <div className="w-full p-2.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs space-y-1.5">
                        <div className="flex items-center gap-1.5 font-semibold">
                          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                          <span>
                            {uncollectedCount > 0
                              ? `Lưu ý: Có ${uncollectedCount} / ${settlementQr.matches.length} trận chưa thu đủ tiền từ thành viên.`
                              : `Lưu ý: Phát hiện ${qrAnomalyItems.length} dấu hiệu cần kiểm tra trước khi chuyển tiền.`}
                          </span>
                        </div>
                        {qrAnomalyItems.length > 0 ? (
                          <ul className="list-disc pl-5 space-y-0.5 text-[11px] text-amber-800 dark:text-amber-300">
                            {qrAnomalyItems.slice(0, 5).map((item, idx) => (
                              <li key={`${item.matchId}_${idx}`}>
                                <strong>{item.label}:</strong> {item.detail}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="text-[11px] text-amber-700 dark:text-amber-300">
                            Hệ thống vẫn cho phép hoàn ứng trước nếu bạn đồng ý.
                            Vui lòng kiểm tra kỹ trước khi xác nhận.
                          </p>
                        )}
                      </div>
                    );
                  })()}

                  {/* VietQR Image */}
                  <div className="relative group">
                    <img
                      src={getVietQrUrl(
                        settlementQr.recipient,
                        settlementQr.amount,
                        settlementQr.memo,
                      )}
                      alt="VietQR Payout"
                      className="w-64 h-64 sm:w-72 sm:h-72 object-contain rounded-xl bg-white p-2.5 border shadow-sm"
                    />
                  </div>

                  {/* Thông tin chuyển khoản chi tiết */}
                  <div className="w-full space-y-2 pt-1 text-xs">
                    <div className="flex items-center justify-between p-2 rounded bg-background border">
                      <span className="text-muted-foreground">Ngân hàng:</span>
                      <strong className="text-foreground font-semibold">
                        {settlementQr.recipient.bankName ||
                          settlementQr.recipient.bankBin}
                      </strong>
                    </div>

                    <div className="flex items-center justify-between p-2 rounded bg-background border">
                      <span className="text-muted-foreground">
                        Số tài khoản:
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-sm text-primary">
                          {settlementQr.recipient.accountNumber}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          title="Sao chép số tài khoản"
                          onClick={() => {
                            navigator.clipboard.writeText(
                              settlementQr.recipient.accountNumber || "",
                            );
                            toast({ title: "Đã sao chép số tài khoản" });
                          }}
                        >
                          <Copy className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-2 rounded bg-background border">
                      <span className="text-muted-foreground">
                        Chủ tài khoản:
                      </span>
                      <strong className="text-foreground uppercase font-semibold">
                        {settlementQr.recipient.accountHolder}
                      </strong>
                    </div>

                    <div className="flex items-center justify-between p-2 rounded bg-emerald-500/10 border border-emerald-500/20">
                      <span className="text-emerald-800 dark:text-emerald-300 font-medium">
                        Số tiền chuyển:
                      </span>
                      <div className="flex items-center gap-1.5">
                        <strong className="text-sm font-bold text-emerald-700 dark:text-emerald-400">
                          {settlementQr.amount.toLocaleString()} VND
                        </strong>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6 text-emerald-700 dark:text-emerald-400"
                          title="Sao chép số tiền"
                          onClick={() => {
                            navigator.clipboard.writeText(
                              String(settlementQr.amount),
                            );
                            toast({ title: "Đã sao chép số tiền" });
                          }}
                        >
                          <Copy className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between p-2 rounded bg-background border">
                      <span className="text-muted-foreground">
                        Nội dung CK:
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-foreground">
                          {settlementQr.memo}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          title="Sao chép nội dung chuyển khoản"
                          onClick={() => {
                            navigator.clipboard.writeText(settlementQr.memo);
                            toast({
                              title: "Đã sao chép nội dung chuyển khoản",
                            });
                          }}
                        >
                          <Copy className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  </div>

                  {/* Danh sách các trận trong QR này */}
                  <div className="w-full space-y-1.5 pt-1">
                    <p className="text-[11px] font-semibold text-muted-foreground">
                      Bao gồm {settlementQr.matches.length} trận:
                    </p>
                    <div className="max-h-36 overflow-y-auto divide-y border rounded bg-background p-1.5 text-[11px]">
                      {settlementQr.matches.map((m: any) => {
                        const mDate = m.date ? new Date(m.date) : null;
                        const dateLabel =
                          mDate && !isNaN(mDate.getTime())
                            ? mDate.toLocaleDateString("vi-VN", {
                                weekday: "short",
                                day: "2-digit",
                                month: "2-digit",
                                year: "numeric",
                              })
                            : "Trận đấu";
                        return (
                          <div
                            key={m.id}
                            className="py-1.5 flex items-center justify-between gap-2"
                          >
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-foreground">
                                📅 {dateLabel}{" "}
                                {m.venueName ? `• ${m.venueName}` : ""}
                              </span>
                              {m.isFullyCollected ? (
                                <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-600 dark:text-emerald-400 font-medium">
                                  ✓ Đã thu đủ
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-0.5 text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                                  ⚠️ Chưa đủ (
                                  {m.collectedAmount?.toLocaleString() || 0}đ)
                                </span>
                              )}
                            </div>
                            <span className="font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                              {(
                                m.netPayoutAmount ?? m.totalAmount
                              )?.toLocaleString()}
                              đ
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Cảnh báo: Tiền người khác ứng, bắt buộc chuyển khoản */}
                  <div className="w-full p-2.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-500/10 text-xs space-y-1 text-left">
                    <div className="flex items-center gap-1.5 font-bold text-amber-900 dark:text-amber-200">
                      <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                      <span>CẢNH BÁO: ĐÂY LÀ TIỀN NGƯỜI KHÁC ỨNG SÂN</span>
                    </div>
                    <p className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">
                      Trận này do <strong>{settlementQr.recipient?.accountHolder || "người khác"}</strong> tự bỏ tiền túi ứng trước. Bạn phải <strong>mở App Ngân Hàng quét QR và chuyển tiền thực tế vào tài khoản của họ</strong> trước khi bấm nút xác nhận bên dưới!
                    </p>
                  </div>

                  {/* Nút xác nhận hoàn tiền sau khi chuyển */}
                  <Button
                    className="w-full mt-1 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                    disabled={batchSettlingGid === settlementQr.groupId}
                    onClick={() => handleConfirmSettleFromQr()}
                  >
                    {batchSettlingGid === settlementQr.groupId ? (
                      <Loader2 className="h-4 w-4 animate-spin mr-1.5" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 mr-1.5" />
                    )}
                    Tôi đã chuyển khoản thành công · Xác nhận hoàn tiền
                  </Button>
                </div>
              ) : (
                <div className="p-4 border border-dashed rounded-lg bg-amber-50/30 text-center space-y-3">
                  <p className="text-sm font-semibold text-amber-800 dark:text-amber-300">
                    ⚠️ Nhóm chưa cấu hình thông tin nhận hoàn tiền
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Vui lòng vào mục Cài đặt của nhóm{" "}
                    <strong>{settlementQr.groupName}</strong> và nhập thông tin
                    tại{" "}
                    <em>
                      "Thông tin nhận hoàn tiền ứng sân (VietQR / Ngân hàng)"
                    </em>{" "}
                    để tạo mã QR tự động.
                  </p>
                  <div className="p-2.5 rounded-lg border border-rose-300 dark:border-rose-800 bg-rose-500/10 text-xs text-left space-y-1">
                    <div className="flex items-center gap-1.5 font-bold text-rose-900 dark:text-rose-200">
                      <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
                      <span>CẢNH BÁO: CHƯA CHUYỂN KHOẢN VÀO TÀI KHOẢN</span>
                    </div>
                    <p className="text-[11px] leading-relaxed text-rose-800 dark:text-rose-300">
                      Khoản tiền này là của người khác ứng. Bạn <strong>không được xác nhận hoàn tiền</strong> nếu chưa chuyển khoản trực tiếp ngoài app hoặc chưa đưa tiền mặt cho người nhận!
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    className="w-full text-xs"
                    disabled={batchSettlingGid === settlementQr.groupId}
                    onClick={() => handleConfirmSettleFromQr()}
                  >
                    {batchSettlingGid === settlementQr.groupId ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />
                    ) : (
                      <Check className="h-3.5 w-3.5 mr-1" />
                    )}
                    Tôi xác nhận đã chuyển khoản ngoài · Đã hoàn tiền thủ công (
                    {Math.round(settlementQr.amount).toLocaleString()} VND)
                  </Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Account-level refund (payout) bank account, shared across all groups */}
      <Dialog open={payoutAccountOpen} onOpenChange={setPayoutAccountOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Tài khoản hoàn tiền</DialogTitle>
            <DialogDescription>
              Tài khoản ngân hàng nhận hoàn tiền khi bạn ứng tiền sân. Dùng chung cho mọi nhóm bạn tham gia.
            </DialogDescription>
          </DialogHeader>
          {payoutAccountOpen && (
            <PayoutAccountForm
              loadUrl="/platform/me/payout"
              saveUrl="/platform/me/payout"
            />
          )}
        </DialogContent>
      </Dialog>
    </main>
  );
};

export default Groups;
