import { useGroup } from "@/contexts/GroupContext";
import { useAuth } from "@/contexts/AuthContext";
import { useGroupRole } from "@/hooks/useGroupRole";
import { groupIdOf } from "@/lib/groups";
import { hasFeature } from "@/lib/features";
import { apiRequest } from "@/lib/api";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { MemberAvatar } from "@/components/MemberAvatar";
import { uploadMemberAvatar } from "@/lib/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import {
  Plus,
  Search,
  Trash2,
  Users,
  Loader2,
  DollarSign,
  BadgePercent,
  Pencil,
  ArrowUp,
  UserX,
  CheckSquare,
  Square,
  Repeat,
  X,
  Trophy,
  ChevronDown,
  MoreHorizontal,
  UserCheck,
  Calendar,
  Camera,
  Send,
  BellOff,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import {
  collection,
  getDocs,
  addDoc,
  deleteDoc,
  doc,
  serverTimestamp,
  query,
  collectionGroup,
  where,
  getDoc,
  orderBy,
  Timestamp,
  writeBatch,
  updateDoc,
} from "firebase/firestore";
import { useToast } from "@/components/ui/use-toast";
import { db } from "@/lib/firebase";
import { cn, formatMatchDateTime } from "@/lib/utils";
import { apiRequest } from "@/lib/api";
import { accountErrorMessage, isValidUsername } from "@/lib/account";
import {
  AccountCredentialsDialog,
  GroupJoinLinkButton,
  MemberAccountDraft,
  MemberAccountDraftFields,
  MemberAccountSection,
} from "@/components/MemberAccountSection";

// Interfaces
interface Member {
  id: string;
  name: string;
  nickname?: string;
  avatarUrl?: string;
  accountAvatarUrl?: string;
  isExemptFromPayment?: boolean;
  autoAttendance?: boolean;
  inactive?: boolean;
  isPriority?: boolean;
  autoCoverWhenPayer?: boolean;
  accountUid?: string | null;
  elo?: number;
  eloRank?: number;
  eloTier?: string;
  sessionsPlayed?: number;
  attendanceRate?: number;
  participationRank?: number;
  participationTier?: string;
  matchesPlayed?: number;
  wins?: number;
  draws?: number;
  losses?: number;
  winRate?: number;
  recentForm?: string[];
}

interface MemberStats {
  totalPaid: number;
  lastMatchDate?: Date;
  matchCount: number;
}

function parseFirestoreDate(value: unknown): Date | null {
  if (!value) return null;
  if (typeof value === "object" && value !== null && "toDate" in value && typeof (value as Timestamp).toDate === "function") {
    const d = (value as Timestamp).toDate();
    return isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(value as string | number);
  return isNaN(d.getTime()) ? null : d;
}

function getDaysSince(date: Date, now: Date = new Date()): number {
  return Math.max(0, Math.floor((now.getTime() - date.getTime()) / 86_400_000));
}

interface Share {
  id: string;
  memberId: string;
  teamId: string; // Add teamId
  amount: number;
  status: "PAID" | "UNPAID";
  createdAt: Timestamp;
}

interface Match {
  id: string;
  date: Timestamp | string;
  teamNames?: { [key: string]: string }; // Add teamNames
}

interface MemberDetailsProps {
  memberId: string;
}

// MemberDetails Component
const MemberDetails = ({ memberId }: MemberDetailsProps) => {
  const { groupId } = useGroup();
  const [history, setHistory] = useState<
    { matchDate: Date; share: Share; teamName: string }[]
  >([]);
  const [isLoading, setIsLoading] = useState(true);
  const { toast } = useToast();

  useEffect(() => {
    const fetchHistory = async () => {
      setIsLoading(true);
      try {
        const member = await getDoc(doc(db, "members", memberId));
        if (!member.exists() || groupIdOf(member.data()) !== groupId) {
          setHistory([]);
          return;
        }
        const sharesQuery = query(
          collectionGroup(db, "shares"),
          where("groupId", "==", groupId),
          where("memberId", "==", memberId),
          where("status", "==", "PAID"),
          orderBy("createdAt", "desc")
        );

        const sharesSnapshot = await getDocs(sharesQuery);
        const historyData = await Promise.all(
          sharesSnapshot.docs.map(async (shareDoc) => {
            const share = { id: shareDoc.id, ...shareDoc.data() } as Share;
            // shares collection is a subcollection of a match document
            const matchRef = shareDoc.ref.parent.parent;
            if (!matchRef) return null;

            const matchSnap = await getDoc(matchRef);
            if (!matchSnap.exists()) return null;

            const match = matchSnap.data() as Match;
            const dateValue = match.date;
            if (!dateValue) return null; // Guard against missing date

            const matchDate = (dateValue as Timestamp).toDate
              ? (dateValue as Timestamp).toDate()
              : new Date(dateValue as string);

            if (isNaN(matchDate.getTime())) return null; // Guard against invalid date

            const teamName =
              match.teamNames?.[share.teamId] || `Đội ${share.teamId}`;

            return {
              matchDate,
              share: share,
              teamName,
            };
          })
        );

        setHistory(
          historyData.filter(Boolean) as {
            matchDate: Date;
            share: Share;
            teamName: string;
          }[]
        );
      } catch (error) {
        console.error("Error fetching member history:", error);
        toast({
          variant: "destructive",
          title: "Error",
          description: "Could not fetch member's match history.",
        });
      } finally {
        setIsLoading(false);
      }
    };

    fetchHistory();
  }, [memberId, toast, groupId]);

  if (isLoading) {
    return (
      <div className="flex justify-center items-center p-8">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (history.length === 0) {
    return (
      <p className="text-center text-muted-foreground p-8">
        Không có lịch sử thanh toán.
      </p>
    );
  }

  return (
    <div className="max-h-[60vh] overflow-y-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Ngày trận đấu</TableHead>
            <TableHead>Tên đội</TableHead>
            <TableHead className="text-right">Số tiền</TableHead>
            <TableHead>Trạng thái</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {history.map((item) => (
            <TableRow key={item.share.id}>
              <TableCell>
                {formatMatchDateTime(item.matchDate)}
              </TableCell>
              <TableCell>Đội {item.teamName}</TableCell>
              <TableCell className="text-right font-medium">
                {item.share.amount.toLocaleString()} VNĐ
              </TableCell>
              <TableCell>
                <Badge className="bg-green-100 text-green-800 hover:bg-green-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/20">
                  Đã trả
                </Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
};

// Main Members Component

interface MemberNotifyInfo {
  linked: boolean;
  enabled: boolean;
  lastError: string | null;
}

const Members = () => {
  const { groupId, group } = useGroup();
  const { user } = useAuth();
  const { isManager } = useGroupRole(groupId);
  const [members, setMembers] = useState<Member[]>([]);
  const [notifyMap, setNotifyMap] = useState<Map<string, MemberNotifyInfo>>(new Map());
  const [unlinkingNotifyId, setUnlinkingNotifyId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [activityFilter, setActivityFilter] = useState<"all" | "30d" | "60d" | "90d" | "never">("all");
  const [sortBy, setSortBy] = useState<"default" | "oldest_active" | "recent_active">("default");
  const [newMemberName, setNewMemberName] = useState("");
  const [newMemberNickname, setNewMemberNickname] = useState("");
  const [newMemberIsExempt, setNewMemberIsExempt] = useState(false);
  const [newMemberAutoAttendance, setNewMemberAutoAttendance] = useState(false);
  const [newAccountDraft, setNewAccountDraft] = useState<MemberAccountDraft>({
    mode: "skip",
    username: "",
    targetAccountUid: "",
  });
  const [newCredentials, setNewCredentials] = useState<{
    title: string;
    username: string;
    tempPassword?: string;
    inviteUrl?: string;
    memberName: string;
  } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isAdding, setIsAdding] = useState(false);
  const [memberStats, setMemberStats] = useState<Map<string, MemberStats>>(
    new Map()
  );
  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [detailsMember, setDetailsMember] = useState<Member | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  // Multi-select state for bulk actions.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [isSyncingElo, setIsSyncingElo] = useState(false);
  const [uploadingAvatarId, setUploadingAvatarId] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);
  const pendingAvatarMemberIdRef = useRef<string | null>(null);
  const { toast } = useToast();

  const triggerAvatarUpload = (memberId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (uploadingAvatarId) return;
    pendingAvatarMemberIdRef.current = memberId;
    if (avatarInputRef.current) {
      avatarInputRef.current.value = "";
      avatarInputRef.current.click();
    }
  };

  const handleAvatarFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const memberId = pendingAvatarMemberIdRef.current;
    pendingAvatarMemberIdRef.current = null;
    if (!file || !memberId || !groupId) return;

    setUploadingAvatarId(memberId);
    try {
      const avatarUrl = await uploadMemberAvatar(groupId, memberId, file);
      await updateDoc(doc(db, "members", memberId), {
        avatarUrl,
        updatedAt: serverTimestamp(),
      });
      setMembers((prev) =>
        prev.map((m) => (m.id === memberId ? { ...m, avatarUrl } : m))
      );
      setDetailsMember((prev) =>
        prev && prev.id === memberId ? { ...prev, avatarUrl } : prev
      );
      toast({ title: "Đã cập nhật ảnh đại diện" });
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Lỗi tải ảnh đại diện",
        description: err?.message || "Không thể tải ảnh lên",
      });
    } finally {
      setUploadingAvatarId(null);
    }
  };

  const handleSyncElo = async () => {
    const isParticipation = hasFeature(groupId, group, "participationLeaderboard");
    setIsSyncingElo(true);
    try {
      await apiRequest("POST", `/groups/${groupId}/elo/sync`);
      toast({
        title: isParticipation
          ? "Đã đồng bộ BXH tham gia"
          : "Đã đồng bộ ELO thành công",
        description: isParticipation
          ? "Bảng xếp hạng số buổi tham gia toàn bộ thành viên đã được cập nhật."
          : "Bảng xếp hạng và điểm ELO toàn bộ thành viên đã được cập nhật.",
      });
      await fetchMembersAndStats();
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: isParticipation ? "Lỗi đồng bộ BXH tham gia" : "Lỗi đồng bộ ELO",
        description: err.message || (isParticipation ? "Không thể đồng bộ BXH tham gia" : "Không thể đồng bộ ELO"),
      });
    } finally {
      setIsSyncingElo(false);
    }
  };

  const handleClaimSelf = async (memberId: string) => {
    if (!user) {
      toast({ variant: "destructive", title: "Vui lòng đăng nhập" });
      return;
    }
    setClaimingId(memberId);
    try {
      await updateDoc(doc(db, "members", memberId), {
        accountUid: user.uid,
        updatedAt: serverTimestamp(),
      });
      setMembers((prev) =>
        prev.map((m) => (m.id === memberId ? { ...m, accountUid: user.uid } : m))
      );
      toast({
        title: "Đã liên kết hồ sơ của bạn thành công",
        description: "Từ nay các trận bạn ứng tiền trong nhóm này sẽ tự động được nhận diện vào bảng đối soát hoàn tiền.",
      });
    } catch (err: any) {
      toast({ variant: "destructive", title: "Lỗi liên kết", description: err.message });
    } finally {
      setClaimingId(null);
    }
  };

  const handleUnclaimSelf = async (memberId: string) => {
    if (!user) return;
    setClaimingId(memberId);
    try {
      await updateDoc(doc(db, "members", memberId), {
        accountUid: null,
        updatedAt: serverTimestamp(),
      });
      setMembers((prev) =>
        prev.map((m) => (m.id === memberId ? { ...m, accountUid: null } : m))
      );
      toast({
        title: "Đã hủy liên kết tài khoản với hồ sơ này",
      });
    } catch (err: any) {
      toast({ variant: "destructive", title: "Lỗi hủy liên kết", description: err.message });
    } finally {
      setClaimingId(null);
    }
  };

  const fetchMembersAndStats = useCallback(async () => {
    setIsLoading(true);
    try {
      const [membersSnapshot, matchesSnapshot, sharesSnapshot] = await Promise.all([
        getDocs(query(collection(db, "members"), where("groupId", "==", groupId))),
        getDocs(query(collection(db, "matches"), where("groupId", "==", groupId))),
        getDocs(query(collectionGroup(db, "shares"), where("groupId", "==", groupId))),
      ]);

      // Match-mode opponents are payers only, not group members.
      const membersList = membersSnapshot.docs
        .filter((doc) => !doc.data().isOpponent)
        .map((doc) => {
          const data = doc.data();
          return {
            id: doc.id,
            ...data,
            avatarUrl: data.avatarUrl || data.accountAvatarUrl || undefined,
          } as Member;
        });
      setMembers(membersList);

      const matchDateMap = new Map<string, Date>();
      matchesSnapshot.forEach((mDoc) => {
        const parsed = parseFirestoreDate(mDoc.data().date);
        if (parsed) matchDateMap.set(mDoc.id, parsed);
      });

      const stats = new Map<string, MemberStats>();
      const memberMatchSets = new Map<string, Set<string>>();

      sharesSnapshot.forEach((shareDoc) => {
        const share = shareDoc.data();
        const memberId = share.memberId as string | undefined;
        if (!memberId) return;

        const currentStats = stats.get(memberId) || { totalPaid: 0, matchCount: 0 };
        if (share.status === "PAID") {
          currentStats.totalPaid += Number(share.amount || 0);
        }

        const matchId = shareDoc.ref.parent.parent?.id;
        if (matchId) {
          let matchSet = memberMatchSets.get(memberId);
          if (!matchSet) {
            matchSet = new Set<string>();
            memberMatchSets.set(memberId, matchSet);
          }
          matchSet.add(matchId);

          const matchDate = matchDateMap.get(matchId);
          if (matchDate && (!currentStats.lastMatchDate || matchDate > currentStats.lastMatchDate)) {
            currentStats.lastMatchDate = matchDate;
          }
        }

        stats.set(memberId, currentStats);
      });

      memberMatchSets.forEach((set, memberId) => {
        const currentStats = stats.get(memberId);
        if (currentStats) currentStats.matchCount = set.size;
      });

      setMemberStats(stats);
    } catch (error) {
      console.error("Error fetching members and stats: ", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "Could not fetch data from the database.",
      });
    } finally {
      setIsLoading(false);
    }
  }, [toast, groupId]);

  useEffect(() => {
    fetchMembersAndStats();
  }, [fetchMembersAndStats]);

  const fetchNotifyStatuses = useCallback(async () => {
    if (!groupId || !isManager) {
      setNotifyMap(new Map());
      return;
    }
    try {
      const data = await apiRequest("GET", `/groups/${groupId}/member-notifications`);
      const next = new Map<string, MemberNotifyInfo>();
      for (const item of data?.items || []) {
        const tg = item?.channels?.telegram;
        if (item?.memberId && tg) {
          next.set(item.memberId, {
            linked: Boolean(tg.linked),
            enabled: Boolean(tg.enabled),
            lastError: tg.lastError || null,
          });
        }
      }
      setNotifyMap(next);
    } catch {
      // Non-fatal: keep members page usable if notification status cannot load.
    }
  }, [groupId, isManager]);

  useEffect(() => {
    fetchNotifyStatuses();
  }, [fetchNotifyStatuses]);

  const handleUnlinkTelegram = async (member: Member) => {
    setUnlinkingNotifyId(member.id);
    try {
      await apiRequest(
        "DELETE",
        `/groups/${groupId}/members/${member.id}/notifications/telegram`
      );
      setNotifyMap((prev) => {
        const next = new Map(prev);
        next.set(member.id, { linked: false, enabled: false, lastError: null });
        return next;
      });
      toast({
        title: "Đã hủy liên kết Telegram",
        description: `${member.name} có thể liên kết lại tài khoản Telegram khác từ trang công khai.`,
      });
    } catch (err: any) {
      toast({
        variant: "destructive",
        title: "Lỗi hủy liên kết Telegram",
        description: err?.message || "Không thể hủy liên kết",
      });
    } finally {
      setUnlinkingNotifyId(null);
    }
  };

  const removeDiacritics = (str: string) => {
    return str
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D");
  };

  const filteredMembers = useMemo(() => {
    const now = new Date();
    const minDays =
      activityFilter === "30d"
        ? 30
        : activityFilter === "60d"
        ? 60
        : activityFilter === "90d"
        ? 90
        : null;

    return members
      .filter((m) => {
        if (!showInactive && m.inactive) return false;
        const lowerCaseSearch = removeDiacritics(search.toLowerCase());
        const matchesSearch =
          removeDiacritics(m.name.toLowerCase()).includes(lowerCaseSearch) ||
          (m.nickname &&
            removeDiacritics(m.nickname.toLowerCase()).includes(lowerCaseSearch));
        if (!matchesSearch) return false;

        if (activityFilter !== "all") {
          const lastDate = memberStats.get(m.id)?.lastMatchDate;
          if (activityFilter === "never") return !lastDate;
          if (minDays !== null) {
            if (!lastDate) return true;
            return getDaysSince(lastDate, now) >= minDays;
          }
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === "oldest_active") {
          const aTime = memberStats.get(a.id)?.lastMatchDate?.getTime() ?? 0;
          const bTime = memberStats.get(b.id)?.lastMatchDate?.getTime() ?? 0;
          return aTime - bTime;
        }
        if (sortBy === "recent_active") {
          const aTime = memberStats.get(a.id)?.lastMatchDate?.getTime() ?? 0;
          const bTime = memberStats.get(b.id)?.lastMatchDate?.getTime() ?? 0;
          return bTime - aTime;
        }
        // Priority first, then normal, then inactive
        const rankOf = (m: Member) =>
          m.inactive ? 2 : m.isPriority ? 0 : 1;
        return rankOf(a) - rankOf(b);
      });
  }, [members, search, showInactive, activityFilter, sortBy, memberStats]);

  const handleAddMember = async () => {
    if (!newMemberName.trim()) {
      toast({
        variant: "destructive",
        title: "Validation Error",
        description: "Member name cannot be empty.",
      });
      return;
    }
    if (newAccountDraft.mode === "create" && !isValidUsername(newAccountDraft.username)) {
      toast({
        variant: "destructive",
        title: "Username không hợp lệ",
        description: accountErrorMessage("INVALID_USERNAME"),
      });
      return;
    }
    if (newAccountDraft.mode === "link" && !newAccountDraft.targetAccountUid) {
      toast({
        variant: "destructive",
        title: "Chưa chọn tài khoản",
        description: "Hãy chọn 1 tài khoản có sẵn hoặc chuyển sang Để sau.",
      });
      return;
    }
    setIsAdding(true);
    try {
      const createdRef = await addDoc(collection(db, "members"), {
        groupId,
        name: newMemberName,
        nickname: newMemberNickname || "",
        isExemptFromPayment: newMemberIsExempt,
        autoAttendance: newMemberAutoAttendance,
        createdAt: serverTimestamp(),
      });
      if (newAccountDraft.mode === "create") {
        try {
          const res = (await apiRequest("POST", `/groups/${groupId}/members/${createdRef.id}/create-account`, {
            username: newAccountDraft.username.trim().toLowerCase(),
            displayName: newMemberName.trim(),
          })) as { username: string; tempPassword: string };
          setNewCredentials({
            title: "Đã tạo thành viên & tài khoản",
            username: res.username,
            tempPassword: res.tempPassword,
            memberName: newMemberName.trim(),
          });
        } catch (accErr) {
          toast({
            variant: "destructive",
            title: "Đã thêm thành viên nhưng tạo TK thất bại",
            description: accErr instanceof Error ? accountErrorMessage(accErr.message) : undefined,
          });
        }
      } else if (newAccountDraft.mode === "link") {
        try {
          await apiRequest("POST", `/groups/${groupId}/members/${createdRef.id}/link-account`, {
            accountUid: newAccountDraft.targetAccountUid,
          });
        } catch (accErr) {
          toast({
            variant: "destructive",
            title: "Đã thêm thành viên nhưng gắn TK thất bại",
            description: accErr instanceof Error ? accountErrorMessage(accErr.message) : undefined,
          });
        }
      }
      toast({
        title: "Success",
        description: `Member "${newMemberName}" has been added.`,
      });
      setNewMemberName("");
      setNewMemberNickname("");
      setNewMemberIsExempt(false);
      setNewMemberAutoAttendance(false);
      setNewAccountDraft({ mode: "skip", username: "", targetAccountUid: "" });
      setIsAddModalOpen(false);
      fetchMembersAndStats(); // Refresh the list
    } catch (error) {
      console.error("Error adding member: ", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "Could not add the new member.",
      });
    } finally {
      setIsAdding(false);
    }
  };

  const handleDeleteMember = async (id: string, name: string) => {
    const originalMembers = [...members];
    setMembers(members.filter((m) => m.id !== id));

    try {
      await deleteDoc(doc(db, "members", id));
      toast({
        title: "Success",
        description: `Member "${name}" has been deleted.`,
      });
      // No need to refetch, stats for deleted member will just be ignored
    } catch (error) {
      console.error("Error deleting member: ", error);
      setMembers(originalMembers); // Revert on error
      toast({
        variant: "destructive",
        title: "Error",
        description: "Could not delete the member. Please try again.",
      });
    }
  };

  const handleToggleMemberField = async (
    memberId: string,
    field: "isExemptFromPayment" | "inactive" | "isPriority" | "autoAttendance",
    currentValue: boolean,
    label: string
  ) => {
    try {
      await updateDoc(doc(db, "members", memberId), { [field]: !currentValue });
      setMembers((prev) =>
        prev.map((m) => (m.id === memberId ? { ...m, [field]: !currentValue } : m))
      );
      toast({
        title: "Thành công",
        description: `Đã ${!currentValue ? "bật" : "tắt"} "${label}".`,
      });
    } catch (error) {
      console.error(`Error toggling ${field}:`, error);
      toast({
        variant: "destructive",
        title: "Lỗi",
        description: "Không thể cập nhật trạng thái. Vui lòng thử lại.",
      });
    }
  };

  const handleUpdateMember = async (
    id: string,
    updatedData: Partial<Member>
  ) => {
    const stripUndefined = (data: Partial<Member>) =>
      Object.fromEntries(
        Object.entries(data).filter(([key, value]) => value !== undefined && ["name", "nickname", "isExemptFromPayment", "autoAttendance", "inactive", "isPriority", "autoCoverWhenPayer"].includes(key))
      );

    if (!updatedData.name?.trim()) {
      toast({
        variant: "destructive",
        title: "Lỗi",
        description: "Tên thành viên không được để trống.",
      });
      return;
    }
    setIsUpdating(true);
    try {
      const memberRef = doc(db, "members", id);

      await updateDoc(memberRef, stripUndefined(updatedData));

      toast({
        title: "Thành công",
        description: "Đã cập nhật thông tin thành viên.",
      });
      fetchMembersAndStats(); // Refresh the list
      setIsEditModalOpen(false); // Close the modal
      setEditingMember(null);
    } catch (error) {
      console.error("Error updating member:", error);
      toast({
        variant: "destructive",
        title: "Lỗi",
        description: "Không thể cập nhật thông tin thành viên.",
      });
    } finally {
      setIsUpdating(false);
    }
  };

  // ===== Bulk actions =====
  type BulkField =
    | "isExemptFromPayment"
    | "autoAttendance"
    | "inactive"
    | "isPriority";

  const bulkLabels: Record<BulkField, string> = {
    isExemptFromPayment: "Miễn chia tiền",
    autoAttendance: "Auto Điểm danh",
    inactive: "Inactive",
    isPriority: "Ưu tiên",
  };

  const selectedCount = selectedIds.size;

  const visibleSelectedIds = useMemo(
    () => filteredMembers.filter((m) => selectedIds.has(m.id)).map((m) => m.id),
    [filteredMembers, selectedIds]
  );

  const allVisibleSelected =
    filteredMembers.length > 0 &&
    visibleSelectedIds.length === filteredMembers.length;

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        filteredMembers.forEach((m) => next.delete(m.id));
      } else {
        filteredMembers.forEach((m) => next.add(m.id));
      }
      return next;
    });
  };

  const clearSelection = () => setSelectedIds(new Set());

  const handleBulkUpdate = async (field: BulkField, value: boolean) => {
    if (selectedCount === 0) return;
    setIsBulkProcessing(true);
    try {
      const batch = writeBatch(db);
      selectedIds.forEach((id) => {
        batch.update(doc(db, "members", id), { [field]: value });
      });
      await batch.commit();

      // Optimistic local update so UI reflects change without a re-fetch.
      setMembers((prev) =>
        prev.map((m) =>
          selectedIds.has(m.id) ? { ...m, [field]: value } : m
        )
      );

      toast({
        title: "Đã cập nhật",
        description: `${value ? "Bật" : "Tắt"} "${bulkLabels[field]}" cho ${selectedCount} thành viên.`,
      });
      clearSelection();
    } catch (error) {
      console.error("Bulk update failed:", error);
      toast({
        variant: "destructive",
        title: "Lỗi",
        description: "Không thể cập nhật hàng loạt. Vui lòng thử lại.",
      });
      fetchMembersAndStats();
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const handleBulkDelete = async () => {
    if (selectedCount === 0) return;
    setIsBulkProcessing(true);
    try {
      const batch = writeBatch(db);
      selectedIds.forEach((id) => {
        batch.delete(doc(db, "members", id));
      });
      await batch.commit();

      const idsToRemove = new Set(selectedIds);
      setMembers((prev) => prev.filter((m) => !idsToRemove.has(m.id)));

      toast({
        title: "Đã xoá",
        description: `Đã xoá ${selectedCount} thành viên.`,
      });
      clearSelection();
      setIsBulkDeleteOpen(false);
    } catch (error) {
      console.error("Bulk delete failed:", error);
      toast({
        variant: "destructive",
        title: "Lỗi",
        description: "Không thể xoá hàng loạt. Vui lòng thử lại.",
      });
      fetchMembersAndStats();
    } finally {
      setIsBulkProcessing(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-background via-secondary/20 to-background">
      <div className="container mx-auto px-3 sm:px-6 py-5 sm:py-8 max-w-5xl space-y-5">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2.5 sm:p-3 bg-primary rounded-xl shadow-card shrink-0">
              <Users className="h-5 w-5 sm:h-6 sm:w-6 text-white" />
            </div>
            <div className="min-w-0">
              <h1 className="text-2xl sm:text-3xl font-bold text-foreground truncate">
                Quản lý thành viên
              </h1>
              <p className="text-sm text-muted-foreground">
                {filteredMembers.length} thành viên đang hiển thị
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              size="sm"
              onClick={() => setIsAddModalOpen(true)}
              className="h-9 px-3.5 gap-1.5"
            >
              <Plus className="h-4 w-4" />
              <span>Thêm thành viên</span>
            </Button>
            {isManager && <GroupJoinLinkButton groupId={groupId} groupName={group?.name} />}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="icon"
                  className="h-9 w-9"
                  aria-label="Tùy chọn nâng cao"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem
                  onClick={handleSyncElo}
                  disabled={isSyncingElo}
                >
                  {isSyncingElo ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <Trophy className="h-4 w-4 mr-2 text-amber-500" />
                  )}
                  {hasFeature(groupId, group, "participationLeaderboard")
                    ? (isSyncingElo ? "Đang đồng bộ BXH..." : "Đồng bộ BXH tham gia")
                    : (isSyncingElo ? "Đang đồng bộ ELO..." : "Đồng bộ ELO")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Add Member Dialog */}
        <Dialog open={isAddModalOpen} onOpenChange={setIsAddModalOpen}>
          <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Plus className="h-5 w-5 text-primary" />
                Thêm thành viên mới
              </DialogTitle>
              <DialogDescription>
                Nhập tên đầy đủ và biệt danh (tùy chọn).
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 pt-2">
              <div className="space-y-2">
                <Label htmlFor="new-member-name">Tên đầy đủ *</Label>
                <Input
                  id="new-member-name"
                  placeholder="Ví dụ: Nguyễn Văn A"
                  value={newMemberName}
                  onChange={(e) => setNewMemberName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAddMember()}
                  disabled={isAdding}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="new-member-nickname">Biệt danh</Label>
                <Input
                  id="new-member-nickname"
                  placeholder="Ví dụ: Bún"
                  value={newMemberNickname}
                  onChange={(e) => setNewMemberNickname(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleAddMember()}
                  disabled={isAdding}
                />
              </div>
              <div className="flex flex-wrap items-center gap-5 pt-1">
                <div className="flex items-center space-x-2">
                  <Switch
                    id="exempt-payment-new"
                    checked={newMemberIsExempt}
                    onCheckedChange={setNewMemberIsExempt}
                  />
                  <Label htmlFor="exempt-payment-new" className="whitespace-nowrap">
                    Miễn chia tiền
                  </Label>
                </div>
                <div className="flex items-center space-x-2">
                  <Switch
                    id="auto-attendance-new"
                    checked={newMemberAutoAttendance}
                    onCheckedChange={setNewMemberAutoAttendance}
                  />
                  <Label htmlFor="auto-attendance-new" className="whitespace-nowrap">
                    Auto Điểm danh
                  </Label>
                </div>
              </div>
              {isManager && (
                <MemberAccountDraftFields
                  groupId={groupId}
                  memberName={newMemberName}
                  value={newAccountDraft}
                  onChange={setNewAccountDraft}
                />
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  variant="outline"
                  onClick={() => setIsAddModalOpen(false)}
                  disabled={isAdding}
                >
                  Hủy
                </Button>
                <Button onClick={handleAddMember} disabled={isAdding}>
                  {isAdding ? (
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  ) : (
                    <Plus className="h-4 w-4 mr-2" />
                  )}
                  {isAdding ? "Đang thêm..." : "Thêm"}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Members List */}
        <Card className="shadow-card">
          <CardHeader className="space-y-3 p-4 sm:p-6">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Tìm kiếm theo tên hoặc biệt danh..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-10"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 shrink-0">
                <select
                  aria-label="Sắp xếp thành viên"
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(
                      e.target.value as "default" | "oldest_active" | "recent_active"
                    )
                  }
                  className="h-9 rounded-md border border-input bg-background px-2.5 text-xs sm:text-sm text-foreground"
                >
                  <option value="default">Sắp xếp: Mặc định</option>
                  <option value="oldest_active">Lâu chưa đá nhất</option>
                  <option value="recent_active">Mới đá gần đây</option>
                </select>
                <div className="flex items-center space-x-2">
                  <Switch
                    id="show-inactive"
                    checked={showInactive}
                    onCheckedChange={setShowInactive}
                  />
                  <Label htmlFor="show-inactive" className="whitespace-nowrap text-sm">
                    Hiện inactive
                  </Label>
                </div>
                {filteredMembers.length > 0 && (
                  <label className="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer select-none whitespace-nowrap">
                    <Checkbox
                      checked={allVisibleSelected}
                      onCheckedChange={toggleSelectAllVisible}
                      aria-label="Chọn tất cả"
                    />
                    Chọn tất cả
                  </label>
                )}
              </div>
            </div>

            {/* 1-tap Activity Filter Pills */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {(
                [
                  { id: "all", label: "Tất cả" },
                  { id: "30d", label: "≥ 30 ngày chưa đá" },
                  { id: "60d", label: "≥ 60 ngày chưa đá" },
                  { id: "90d", label: "≥ 90 ngày chưa đá" },
                  { id: "never", label: "Chưa đá trận nào" },
                ] as const
              ).map((pill) => {
                const active = activityFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setActivityFilter(pill.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors border ${
                      active
                        ? "bg-primary text-primary-foreground border-primary shadow-xs"
                        : "bg-background text-muted-foreground border-border hover:text-foreground hover:bg-muted/50"
                    }`}
                  >
                    {pill.label}
                  </button>
                );
              })}
            </div>

            {/* Bulk action bar — sticky when items are selected */}
            {selectedCount > 0 && (
              <div className="sticky top-2 z-20 flex items-center justify-between gap-2 flex-wrap rounded-lg border bg-background/95 backdrop-blur-sm shadow-sm px-3 py-2">
                <div className="flex items-center gap-2 text-sm">
                  <Badge variant="default" className="px-2 py-0.5">
                    Đã chọn {selectedCount}
                  </Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={clearSelection}
                    className="h-7 px-2 text-xs"
                  >
                    <X className="h-3 w-3 mr-1" />
                    Bỏ chọn
                  </Button>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {(
                    [
                      {
                        field: "isExemptFromPayment" as const,
                        label: "Miễn chia",
                        icon: BadgePercent,
                      },
                      {
                        field: "autoAttendance" as const,
                        label: "Auto",
                        icon: Repeat,
                      },
                      {
                        field: "isPriority" as const,
                        label: "Ưu tiên",
                        icon: ArrowUp,
                      },
                      {
                        field: "inactive" as const,
                        label: "Inactive",
                        icon: UserX,
                      },
                    ]
                  ).map(({ field, label, icon: Icon }) => (
                    <DropdownMenu key={field}>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={isBulkProcessing}
                          className="h-8 gap-1.5"
                        >
                          <Icon className="h-3.5 w-3.5" />
                          {label}
                          <ChevronDown className="h-3 w-3 opacity-60" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuLabel>
                          {bulkLabels[field]}
                        </DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onClick={() => handleBulkUpdate(field, true)}
                        >
                          <CheckSquare className="h-4 w-4 mr-2 text-emerald-600" />
                          Bật cho {selectedCount} người
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => handleBulkUpdate(field, false)}
                        >
                          <Square className="h-4 w-4 mr-2 text-muted-foreground" />
                          Tắt cho {selectedCount} người
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ))}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setIsBulkDeleteOpen(true)}
                    disabled={isBulkProcessing}
                    className="h-8 gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  >
                    {isBulkProcessing ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    Xoá
                  </Button>
                </div>
              </div>
            )}
          </CardHeader>
          <CardContent className="px-3 pb-4 sm:px-6 sm:pb-6">
            <div className="space-y-2">
              {isLoading ? (
                <div className="text-center py-12 text-muted-foreground">
                  <Loader2 className="h-10 w-10 mx-auto mb-3 animate-spin opacity-50" />
                  <p>Đang tải danh sách...</p>
                </div>
              ) : filteredMembers.length === 0 ? (
                <div className="text-center py-12 text-muted-foreground">
                  <Users className="h-10 w-10 mx-auto mb-3 opacity-50" />
                  <p>Chưa có thành viên nào</p>
                </div>
              ) : (
                filteredMembers.map((member) => {
                  const stats = memberStats.get(member.id);
                  const totalPaid = stats?.totalPaid || 0;
                  const lastMatchDate = stats?.lastMatchDate;
                  const matchCount = stats?.matchCount || 0;
                  const daysSince = lastMatchDate ? getDaysSince(lastMatchDate) : null;
                  const isSelf = member.accountUid === user?.uid;

                  return (
                    <div
                      key={member.id}
                      className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 sm:p-4 rounded-xl border transition-colors ${
                        selectedIds.has(member.id)
                          ? "bg-primary/5 border-primary/40"
                          : member.inactive
                          ? "opacity-55 bg-muted/30"
                          : "bg-card hover:border-primary/30"
                      }`}
                    >
                      <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
                        <Checkbox
                          checked={selectedIds.has(member.id)}
                          onCheckedChange={() => toggleSelect(member.id)}
                          aria-label={`Chọn ${member.name}`}
                          className="mt-1 sm:mt-0 shrink-0"
                        />
                        <div
                          role="button"
                          tabIndex={0}
                          onClick={() => setDetailsMember(member)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setDetailsMember(member);
                            }
                          }}
                          className="flex items-start sm:items-center gap-3 cursor-pointer flex-1 min-w-0"
                        >
                              <button
                                type="button"
                                onClick={(e) => triggerAvatarUpload(member.id, e)}
                                disabled={uploadingAvatarId === member.id}
                                title="Nhấn để đổi ảnh đại diện"
                                className="group/avatar relative shrink-0 rounded-full focus:outline-none focus:ring-2 focus:ring-primary/60"
                              >
                                <MemberAvatar
                                  name={member.name}
                                  avatarUrl={member.avatarUrl}
                                  size="md"
                                  className="h-10 w-10 sm:h-11 sm:w-11 shadow-sm ring-1 ring-border"
                                  fallbackClassName="bg-primary text-white"
                                />
                                <span
                                  className={cn(
                                    "absolute inset-0 rounded-full bg-black/45 text-white flex items-center justify-center transition-opacity",
                                    uploadingAvatarId === member.id
                                      ? "opacity-100"
                                      : "opacity-0 group-hover/avatar:opacity-100"
                                  )}
                                >
                                  {uploadingAvatarId === member.id ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : (
                                    <Camera className="h-4 w-4" />
                                  )}
                                </span>
                              </button>
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <p className="font-semibold text-foreground truncate">
                                    {member.name}
                                  </p>
                                  {member.nickname && (
                                    <Badge variant="secondary" className="text-[11px] px-1.5 py-0">
                                      {member.nickname}
                                    </Badge>
                                  )}
                                  {isSelf && (
                                    <Badge className="bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/40 text-[11px] font-medium">
                                      ⭐ Bạn
                                    </Badge>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {hasFeature(groupId, group, "participationLeaderboard")
                                    ? typeof member.sessionsPlayed === "number" && !member.inactive && (
                                        <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 text-[11px] font-bold tabular-nums">
                                          {member.participationRank ? `#${member.participationRank} • ` : ""}{member.sessionsPlayed} buổi
                                        </Badge>
                                      )
                                    : typeof member.elo === "number" && !member.inactive && (
                                        <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30 text-[11px] font-bold tabular-nums">
                                          {member.eloRank ? `#${member.eloRank} • ` : ""}{member.elo} ELO
                                        </Badge>
                                      )}
                                  {member.isExemptFromPayment && (
                                    <Badge variant="outline" className="border-emerald-500/60 text-emerald-600 text-[11px]">
                                      Miễn chia
                                    </Badge>
                                  )}
                                  {member.isPriority && (
                                    <Badge variant="outline" className="border-amber-500 text-amber-600 text-[11px]">
                                      <ArrowUp className="h-3 w-3 mr-0.5" />
                                      Ưu tiên
                                    </Badge>
                                  )}
                                  {member.autoAttendance && (
                                    <Badge variant="outline" className="border-blue-500 text-blue-500 text-[11px]">
                                      Auto
                                    </Badge>
                                  )}
                                  {member.inactive && (
                                    <Badge variant="outline" className="border-slate-400 text-slate-500 dark:border-slate-600 dark:text-slate-400 text-[11px]">
                                      <UserX className="h-3 w-3 mr-0.5" />
                                      Inactive
                                    </Badge>
                                  )}
                                  {notifyMap.get(member.id)?.linked && (
                                    <Badge
                                      variant="outline"
                                      className={
                                        notifyMap.get(member.id)?.enabled
                                          ? "border-sky-500/60 text-sky-600 dark:text-sky-400 text-[11px]"
                                          : "border-amber-500/60 text-amber-600 dark:text-amber-400 text-[11px]"
                                      }
                                    >
                                      <Send className="h-3 w-3 mr-0.5" />
                                      {notifyMap.get(member.id)?.enabled ? "Telegram" : "Telegram (tắt)"}
                                    </Badge>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5 text-[11px] tabular-nums pt-0.5">
                                  <Calendar className="h-3 w-3 shrink-0 text-muted-foreground" />
                                  {lastMatchDate && daysSince !== null ? (
                                    <span
                                      className={
                                        daysSince >= 60
                                          ? "text-destructive font-medium"
                                          : daysSince >= 30
                                          ? "text-amber-600 dark:text-amber-400 font-medium"
                                          : "text-muted-foreground"
                                      }
                                    >
                                      Lần cuối: {lastMatchDate.toLocaleDateString("vi-VN")} (
                                      {daysSince === 0 ? "hôm nay" : `${daysSince} ngày trước`}) · {matchCount} trận
                                    </span>
                                  ) : (
                                    <span className="text-muted-foreground italic">
                                      Chưa tham gia trận nào
                                    </span>
                                  )}
                                </div>
                              </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 sm:gap-4 pl-7 sm:pl-0 shrink-0 border-t sm:border-t-0 pt-2 sm:pt-0">
                        <div className="sm:text-right">
                          <p className="text-[11px] text-muted-foreground leading-none mb-0.5">
                            Tổng đã trả
                          </p>
                          <p className="font-semibold text-emerald-600 dark:text-emerald-400 flex items-center sm:justify-end gap-0.5 text-sm tabular-nums">
                            <DollarSign className="h-3.5 w-3.5 shrink-0" />
                            {totalPaid.toLocaleString()}
                          </p>
                        </div>

                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              aria-label={`Thao tác cho ${member.name}`}
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-56">
                            <DropdownMenuItem
                              onClick={() => {
                                setEditingMember(member);
                                setIsEditModalOpen(true);
                              }}
                            >
                              <Pencil className="h-4 w-4 mr-2 text-muted-foreground" />
                              Chỉnh sửa thông tin
                            </DropdownMenuItem>
                            <DropdownMenuItem onClick={() => setDetailsMember(member)}>
                              <Calendar className="h-4 w-4 mr-2 text-muted-foreground" />
                              Lịch sử tham gia trận
                            </DropdownMenuItem>

                            <DropdownMenuSeparator />

                            <DropdownMenuItem
                              onClick={() =>
                                handleToggleMemberField(
                                  member.id,
                                  "inactive",
                                  !!member.inactive,
                                  "Inactive"
                                )
                              }
                            >
                              <UserX className="h-4 w-4 mr-2 text-muted-foreground" />
                              {member.inactive ? "Kích hoạt lại (Active)" : "Đánh dấu Inactive"}
                            </DropdownMenuItem>

                            <DropdownMenuItem
                              onClick={() =>
                                handleToggleMemberField(
                                  member.id,
                                  "isExemptFromPayment",
                                  !!member.isExemptFromPayment,
                                  "Miễn chia tiền"
                                )
                              }
                            >
                              <BadgePercent className="h-4 w-4 mr-2 text-emerald-600" />
                              {member.isExemptFromPayment ? "Tắt miễn chia tiền" : "Bật miễn chia tiền"}
                            </DropdownMenuItem>

                            <DropdownMenuItem
                              onClick={() =>
                                handleToggleMemberField(
                                  member.id,
                                  "isPriority",
                                  !!member.isPriority,
                                  "Ưu tiên"
                                )
                              }
                            >
                              <ArrowUp className="h-4 w-4 mr-2 text-amber-600" />
                              {member.isPriority ? "Tắt ưu tiên" : "Bật ưu tiên"}
                            </DropdownMenuItem>

                            <DropdownMenuItem
                              onClick={() =>
                                handleToggleMemberField(
                                  member.id,
                                  "autoAttendance",
                                  !!member.autoAttendance,
                                  "Auto điểm danh"
                                )
                              }
                            >
                              <Repeat className="h-4 w-4 mr-2 text-blue-500" />
                              {member.autoAttendance ? "Tắt Auto điểm danh" : "Bật Auto điểm danh"}
                            </DropdownMenuItem>

                            {user && !member.accountUid && (
                              <DropdownMenuItem
                                disabled={claimingId === member.id}
                                onClick={() => handleClaimSelf(member.id)}
                              >
                                <UserCheck className="h-4 w-4 mr-2 text-indigo-600" />
                                Tôi là thành viên này
                              </DropdownMenuItem>
                            )}

                            {isSelf && (
                              <DropdownMenuItem
                                disabled={claimingId === member.id}
                                onClick={() => handleUnclaimSelf(member.id)}
                              >
                                <X className="h-4 w-4 mr-2 text-muted-foreground" />
                                Hủy liên kết tài khoản
                              </DropdownMenuItem>
                            )}

                            {isManager && notifyMap.get(member.id)?.linked && (
                              <DropdownMenuItem
                                disabled={unlinkingNotifyId === member.id}
                                onClick={() => handleUnlinkTelegram(member)}
                              >
                                <BellOff className="h-4 w-4 mr-2 text-sky-600" />
                                Hủy liên kết Telegram
                              </DropdownMenuItem>
                            )}

                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() => handleDeleteMember(member.id, member.name)}
                              className="text-destructive focus:text-destructive"
                            >
                              <Trash2 className="h-4 w-4 mr-2" />
                              Xoá thành viên
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </CardContent>
        </Card>
        {detailsMember && (
          <Dialog
            open={!!detailsMember}
            onOpenChange={(open) => {
              if (!open) setDetailsMember(null);
            }}
          >
            <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>
                  Lịch sử tham gia của {detailsMember.name}
                </DialogTitle>
                <DialogDescription>
                  Tất cả các trận đấu đã thanh toán của thành viên.
                </DialogDescription>
              </DialogHeader>
              <MemberDetails memberId={detailsMember.id} />
            </DialogContent>
          </Dialog>
        )}
        <input
          ref={avatarInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleAvatarFileChange}
        />
        {editingMember && (
          <Dialog open={isEditModalOpen} onOpenChange={setIsEditModalOpen}>
            <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Chỉnh sửa thành viên</DialogTitle>
                <DialogDescription>
                  Cập nhật thông tin cho {editingMember.name}.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                <div className="space-y-2">
                  <Label htmlFor="edit-name">Tên đầy đủ</Label>
                  <Input
                    id="edit-name"
                    defaultValue={editingMember.name}
                    onChange={(e) =>
                      setEditingMember({
                        ...editingMember,
                        name: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-nickname">Biệt danh</Label>
                  <Input
                    id="edit-nickname"
                    defaultValue={editingMember.nickname}
                    onChange={(e) =>
                      setEditingMember({
                        ...editingMember,
                        nickname: e.target.value,
                      })
                    }
                  />
                </div>
                <div className="flex items-center space-x-2">
                  <Switch
                    id="edit-exempt"
                    checked={!!editingMember.isExemptFromPayment}
                    onCheckedChange={(checked) =>
                      setEditingMember({
                        ...editingMember,
                        isExemptFromPayment: checked,
                      })
                    }
                  />
                  <Label htmlFor="edit-exempt">Miễn chia tiền</Label>
                </div>
                <div className="flex items-center space-x-2">
                  <Switch
                    id="edit-auto-attendance"
                    checked={!!editingMember.autoAttendance}
                    onCheckedChange={(checked) =>
                      setEditingMember({
                        ...editingMember,
                        autoAttendance: checked,
                      })
                    }
                  />
                  <Label htmlFor="edit-auto-attendance">Auto Điểm danh</Label>
                </div>
                <div className="flex items-center space-x-2">
                  <Switch
                    id="edit-priority"
                    checked={!!editingMember.isPriority}
                    onCheckedChange={(checked) =>
                      setEditingMember({
                        ...editingMember,
                        isPriority: checked,
                      })
                    }
                  />
                  <Label htmlFor="edit-priority">Ưu tiên (hiện đầu danh sách)</Label>
                </div>
                <div className="flex items-center space-x-2">
                  <Switch
                    id="edit-inactive"
                    checked={!!editingMember.inactive}
                    onCheckedChange={(checked) =>
                      setEditingMember({
                        ...editingMember,
                        inactive: checked,
                      })
                    }
                  />
                  <Label htmlFor="edit-inactive">Inactive (ẩn khỏi điểm danh & setup)</Label>
                </div>

                {isManager && (
                  <div className="border-t pt-3">
                    <MemberAccountSection
                      groupId={groupId}
                      memberId={editingMember.id}
                      memberName={editingMember.name}
                      onAccountChanged={(uid) => {
                        setEditingMember((prev) => (prev ? { ...prev, accountUid: uid } : prev));
                        setMembers((prev) => prev.map((m) => (m.id === editingMember.id ? { ...m, accountUid: uid } : m)));
                      }}
                    />
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  onClick={() => setIsEditModalOpen(false)}
                >
                  Hủy
                </Button>
                <Button
                  onClick={() =>
                    handleUpdateMember(editingMember.id, {
                      name: editingMember.name,
                      nickname: editingMember.nickname,
                      isExemptFromPayment: editingMember.isExemptFromPayment,
                      autoAttendance: editingMember.autoAttendance,
                      inactive: editingMember.inactive,
                      isPriority: editingMember.isPriority,
                    })
                  }
                  disabled={isUpdating}
                >
                  {isUpdating && (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  )}
                  Lưu thay đổi
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        )}

        <AlertDialog open={isBulkDeleteOpen} onOpenChange={setIsBulkDeleteOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Xoá {selectedCount} thành viên?
              </AlertDialogTitle>
              <AlertDialogDescription>
                Hành động này không thể hoàn tác. Các thành viên sau sẽ bị xoá
                khỏi danh sách:
              </AlertDialogDescription>
            </AlertDialogHeader>
            <div className="max-h-48 overflow-y-auto rounded-md border bg-muted/30 p-3 text-sm">
              <ul className="space-y-1">
                {members
                  .filter((m) => selectedIds.has(m.id))
                  .map((m) => (
                    <li key={m.id} className="flex items-center gap-2">
                      <span className="h-1.5 w-1.5 rounded-full bg-destructive" />
                      {m.name}
                      {m.nickname && (
                        <span className="text-muted-foreground text-xs">
                          ({m.nickname})
                        </span>
                      )}
                    </li>
                  ))}
              </ul>
            </div>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={isBulkProcessing}>
                Hủy
              </AlertDialogCancel>
              <AlertDialogAction
                onClick={(e) => {
                  e.preventDefault();
                  handleBulkDelete();
                }}
                disabled={isBulkProcessing}
                className="bg-destructive hover:bg-destructive/90"
              >
                {isBulkProcessing && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Xác nhận xoá
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <AccountCredentialsDialog data={newCredentials} onClose={() => setNewCredentials(null)} />
      </div>
    </div>
  );
};

export default Members;
