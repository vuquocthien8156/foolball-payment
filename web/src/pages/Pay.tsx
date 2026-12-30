import { groupIdOf, scopedKey } from "@/lib/groups";
import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { useGroupLinkedMember } from "@/hooks/useGroupLinkedMember";
import { auth } from "@/lib/firebase";
import { PublicPageShell } from "@/components/PublicPageShell";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import { useState, useEffect, useMemo, useCallback } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  CreditCard,
  DollarSign,
  Users,
  Loader2,
  ChevronsUpDown,
  Check,
  Info,
  Bell,
  Download,
  UsersRound,
  BarChart,
  Star,
} from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { toast } from "@/hooks/use-toast";
import { PayOSCheckoutDialog } from "@/components/PayOSCheckoutDialog";
import {
  collection,
  doc,
  getDocs,
  query,
  where,
  documentId,
  collectionGroup,
  updateDoc,
  getDoc,
  addDoc,
  serverTimestamp,
  Timestamp,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  ensureNotificationToken,
  fetchStoredMemberToken,
  removeNotificationToken,
} from "@/lib/notifications";
import { PWAInstallPrompt } from "@/components/PWAInstallPrompt";
import {
  Bar,
  BarChart as RechartsBarChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { cn, MATCH_TZ, formatMatchDateTime } from "@/lib/utils";
import { Rating } from "@/components/Rating";
import { MemberAvatar } from "@/components/MemberAvatar";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  MemberPaymentHistory,
  MemberPaymentHistorySummary,
} from "@/components/MemberPaymentHistory";
import { useLanguage } from "@/contexts/LanguageContext";

interface Member {
  id: string;
  name: string;
  nickname?: string;
  avatarUrl?: string;
  isExemptFromPayment?: boolean;
  isOpponent?: boolean;
  inactive?: boolean;
}

interface TeamShareInfo {
  memberId: string;
  memberName: string;
  amount: number;
  reason?: string;
  isCurrentUser: boolean;
}

export interface Share {
  id: string;
  memberId?: string;
  memberName?: string;
  matchId: string;
  matchDate: string;
  amount: number;
  teamId: string;
  status?: "PENDING" | "PAID";
  channel?: string;
  isRatingOnly?: boolean;
  ratingOnlyReason?: string;
  // Detailed info
  matchTotalAmount: number;
  teamPercent: number;
  teamName: string;
  teamMemberCount: number;
  teamShares: TeamShareInfo[];
  expenseBreakdown?: {
    expenseId: string;
    description: string;
    amount: number;
  }[];
  calculationDetails?: {
    memberPercent?: number;
    teamTotal: number;
    totalFixedAmount: number;
    remainingAmount: number;
    regularMemberCount: number;
    reason?: string;
  };
}

interface TopPayer {
  name: string;
  total: number;
}

// Helper function to remove Vietnamese diacritics
const removeDiacritics = (str: string) => {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
};

// Define the PayOSCheckout type for TypeScript
declare global {
  interface Window {
    PayOSCheckout: {
      open: (options: {
        paymentLinkId: string;
        onSuccess: () => void;
        onCancel: () => void;
        onExit: () => void;
      }) => void;
    };
  }
}

const Pay = () => {
  const { groupId, group } = useGroup();
  const { memberId: linkedMemberId } = useGroupLinkedMember(groupId);
  const groupPath = useGroupPath();
  const { t, lang, intlLocale } = useLanguage();
  const usesTeams = group?.sport !== "badminton";
  const [members, setMembers] = useState<Member[]>([]);
  const [selectedMemberId, setSelectedMemberId] = useState<string>("");
  const [isGroupPayment, setIsGroupPayment] = useState(false);
  const [groupMemberIds, setGroupMemberIds] = useState<string[]>([]);
  const [unpaidShares, setUnpaidShares] = useState<Share[]>([]);
  const [selectedShares, setSelectedShares] = useState<string[]>([]);
  const [expandedItems, setExpandedItems] = useState<string[]>([]);
  const [isComboboxOpen, setIsComboboxOpen] = useState(false);
  const [isLoadingMembers, setIsLoadingMembers] = useState(true);
  const [isLoadingShares, setIsLoadingShares] = useState(false);
  const [isCreatingPayment, setIsCreatingPayment] = useState(false);
  const [isNotificationEnabled, setIsNotificationEnabled] = useState(false);
  const [isUpdatingNotification, setIsUpdatingNotification] = useState(false);
  const [currentToken, setCurrentToken] = useState<string | null>(null);
  const [topPayers, setTopPayers] = useState<TopPayer[]>([]);
  const [isLoadingStats, setIsLoadingStats] = useState(true);
  const [detailedTeamShares, setDetailedTeamShares] = useState<TeamShareInfo[]>(
    []
  );
  const [isLoadingDetails, setIsLoadingDetails] = useState(false);
  const [isRating, setIsRating] = useState(false);
  const [ratingTargets, setRatingTargets] = useState<Share[]>([]);
  const [ratedMatchIds, setRatedMatchIds] = useState<Set<string>>(new Set());
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const triggerRefresh = () => setRefreshTrigger((prev) => prev + 1);
  const [activePayTab, setActivePayTab] = useState<"unpaid" | "history">("unpaid");
  const [historySummary, setHistorySummary] = useState<MemberPaymentHistorySummary>({
    paidCount: 0,
    paidTotalVnd: 0,
  });
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const handleHistorySummary = useCallback(
    (summary: MemberPaymentHistorySummary, loaded: boolean) => {
      setHistorySummary(summary);
      setHistoryLoaded(loaded);
    },
    []
  );
  const activeHistoryMemberIds = useMemo(
    () => (isGroupPayment ? groupMemberIds : selectedMemberId ? [selectedMemberId] : []),
    [isGroupPayment, groupMemberIds, selectedMemberId]
  );
  const unpaidPayableShares = useMemo(
    () => unpaidShares.filter((s) => s.status === "PENDING" && !s.isRatingOnly),
    [unpaidShares]
  );
  const unpaidPayableTotal = useMemo(
    () => unpaidPayableShares.reduce((sum, s) => sum + s.amount, 0),
    [unpaidPayableShares]
  );
  const [checkoutModal, setCheckoutModal] = useState<{
    open: boolean;
    checkoutUrl: string;
    orderCode?: number | string;
    amount?: number;
    returnUrl?: string;
  }>({ open: false, checkoutUrl: "" });

  const apiBaseUrl = useMemo(() => {
    const envUrl = import.meta.env.VITE_API_URL || "";
    const trimmed = envUrl.endsWith("/") ? envUrl.slice(0, -1) : envUrl;
    if (!trimmed) return "/api";
    if (trimmed.endsWith("/api")) return trimmed;
    return `${trimmed}/api`;
  }, []);

  // [RATING_FLOW_DISABLED] — fetchTopPayers commented out (Top Payers card hidden)
  // const fetchTopPayers = useCallback(async () => {
  //   setIsLoadingStats(true);
  //   try {
  //     const matchesQuery = query(collection(db, "matches"));
  //     const matchesSnapshot = await getDocs(matchesQuery);
  //     const activeMatchDocs = matchesSnapshot.docs.filter(
  //       (doc) => !doc.data().isDeleted
  //     );
  //     if (activeMatchDocs.length === 0) {
  //       setTopPayers([]);
  //       setIsLoadingStats(false);
  //       return;
  //     }
  //     const paymentsByMember = new Map<string, number>();
  //     const shareFetchPromises = activeMatchDocs.map(async (matchDoc) => {
  //       const paidSharesQuery = query(
  //         collection(matchDoc.ref, "shares"),
  //         where("status", "==", "PAID")
  //       );
  //       const sharesSnapshot = await getDocs(paidSharesQuery);
  //       sharesSnapshot.forEach((shareDoc) => {
  //         const share = shareDoc.data();
  //         const currentTotal = paymentsByMember.get(share.memberId) || 0;
  //         paymentsByMember.set(share.memberId, currentTotal + share.amount);
  //       });
  //     });
  //     await Promise.all(shareFetchPromises);
  //     if (paymentsByMember.size === 0) {
  //       setTopPayers([]);
  //       setIsLoadingStats(false);
  //       return;
  //     }
  //     const memberIds = Array.from(paymentsByMember.keys());
  //     const membersQuery = query(
  //       collection(db, "members"),
  //       where(documentId(), "in", memberIds)
  //     );
  //     const membersSnapshot = await getDocs(membersQuery);
  //     const membersMap = new Map(
  //       membersSnapshot.docs.map((doc) => [doc.id, doc.data().name])
  //     );
  //     const allPayers = Array.from(paymentsByMember.entries())
  //       .map(([memberId, total]) => ({
  //         name: membersMap.get(memberId) || "Không rõ",
  //         total,
  //       }))
  //       .sort((a, b) => b.total - a.total);
  //     setTopPayers(allPayers.slice(0, 3));
  //   } catch (error) {
  //     console.error("Error fetching top payers:", error);
  //     toast({
  //       title: "Lỗi",
  //       description: "Không thể tải dữ liệu thống kê.",
  //       variant: "destructive",
  //     });
  //   } finally {
  //     setIsLoadingStats(false);
  //   }
  // }, []);

  useEffect(() => {
    const membersCacheKey = `bun_pay_members_cache_v1:${groupId}`;
    let hasCached = false;
    try {
      const cachedRaw = localStorage.getItem(membersCacheKey);
      if (cachedRaw) {
        const cachedList = JSON.parse(cachedRaw) as Member[];
        if (Array.isArray(cachedList) && cachedList.length > 0) {
          setMembers(cachedList);
          setIsLoadingMembers(false);
          hasCached = true;
        }
      }
    } catch {}

    const fetchMembers = async () => {
      if (!hasCached) setIsLoadingMembers(true);
      try {
        const membersCollectionRef = collection(db, "members");
        const membersSnapshot = await getDocs(query(membersCollectionRef, where("groupId", "==", groupId)));
        const membersList = membersSnapshot.docs.map((doc) => {
          const data = doc.data();
          return {
            id: doc.id,
            ...data,
            avatarUrl: data.avatarUrl || data.accountAvatarUrl || undefined,
          } as Member;
        });
        setMembers(membersList);
        try {
          localStorage.setItem(membersCacheKey, JSON.stringify(membersList));
        } catch {}
      } catch (error) {
        console.error("Error fetching members:", error);
        if (!hasCached) {
          toast({
            variant: "destructive",
            title: t("common.error"),
            description: t("pay.loadMembersError"),
          });
        }
      } finally {
        setIsLoadingMembers(false);
      }
    };
    fetchMembers();
    // [RATING_FLOW_DISABLED] — fetchTopPayers();
  }, [groupId]);

  // Match mode: `?opponent=<id>` is the private pay link for one opponent payer.
  const opponentId = new URLSearchParams(window.location?.search || "").get("opponent");
  const linkedOpponent = members.find((member) => member.id === opponentId && member.isOpponent);
  const selectableMembers = members.filter(
    (member) => !member.isOpponent && !member.inactive
  );

  // Clear stale cached selections pointing to inactive, opponent, or removed members.
  useEffect(() => {
    if (isLoadingMembers || members.length === 0) return;
    const validIds = new Set(selectableMembers.map((m) => m.id));
    if (!opponentId && selectedMemberId && !validIds.has(selectedMemberId)) {
      setSelectedMemberId("");
      try {
        localStorage.removeItem(scopedKey("lastSelectedMemberId", groupId));
      } catch {}
    }
    setGroupMemberIds((prev) => {
      const next = prev.filter((id) => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [isLoadingMembers, members, opponentId, selectedMemberId, groupId]);

  // Effect to load last selected member from localStorage
  useEffect(() => {
    // Lets the cancel page send an opponent back to their own link.
    const linkKey = scopedKey("opponentPayLink", groupId);
    if (opponentId) window.sessionStorage?.setItem(linkKey, opponentId);
    else window.sessionStorage?.removeItem(linkKey);
    if (opponentId) {
      // Do not overwrite the member this browser normally uses.
      setSelectedMemberId(opponentId);
      return;
    }
    if (linkedMemberId) {
      setSelectedMemberId(linkedMemberId);
      return;
    }
    const lastSelectedId = localStorage.getItem(scopedKey("lastSelectedMemberId", groupId));
    if (lastSelectedId) {
      setSelectedMemberId(lastSelectedId);
    }
  }, [groupId, opponentId, linkedMemberId]);

  useEffect(() => {
    const checkNotificationStatus = async () => {
      if (!selectedMemberId) {
        setIsNotificationEnabled(false);
        setCurrentToken(null);
        return;
      }
      try {
        const token = await fetchStoredMemberToken(selectedMemberId);
        setCurrentToken(token);
        setIsNotificationEnabled(!!token);
      } catch (error) {
        console.error("Error checking notification status:", error);
        setIsNotificationEnabled(false);
        setCurrentToken(null);
      }
    };
    if (selectedMemberId) {
      checkNotificationStatus();
    }
  }, [selectedMemberId, members]);

  useEffect(() => {
    if (!isGroupPayment) return;
    let cancelled = false;
    setUnpaidShares([]);
    setSelectedShares([]);
    setExpandedItems([]);
    setIsLoadingShares(groupMemberIds.length > 0);
    if (groupMemberIds.length === 0) return;

    const fetchGroupShares = async () => {
      try {
        const snapshots = await Promise.all(groupMemberIds.map((memberId) => getDocs(query(
          collectionGroup(db, "shares"), where("groupId", "==", groupId), where("memberId", "==", memberId), where("status", "==", "PENDING")
        ))));
        const shareDocs = snapshots.flatMap((snapshot) => snapshot.docs);
        const matchIds = [...new Set(shareDocs.map((snapshot) => snapshot.ref.parent.parent?.id).filter(Boolean))];
        const matches = await Promise.all(matchIds.map((id) => getDoc(doc(db, "matches", id))));
        if (cancelled) return;
        const matchesMap = new Map(matches.filter((snapshot) => snapshot.exists() && groupIdOf(snapshot.data()) === groupId)
          .map((snapshot) => [snapshot.id, snapshot.data()]));
        const debts: Share[] = shareDocs.flatMap((snapshot) => {
          const data = snapshot.data();
          const matchId = snapshot.ref.parent.parent?.id;
          const match = matchesMap.get(matchId);
          if (!match || match.status !== "PUBLISHED" || match.isDeleted ||
              !Number.isSafeInteger(data.amount) || data.amount <= 0) return [];
          const team = match.teamsConfig?.find((item: { id: string }) => item.id === data.teamId);
          return [{
            id: snapshot.ref.path, memberId: data.memberId,
            memberName: members.find((member) => member.id === data.memberId)?.name || t("pay.unknownMember"),
            matchId, matchDate: formatMatchDateTime(match.date, lang), amount: data.amount,
            teamId: data.teamId, status: "PENDING", matchTotalAmount: match.totalAmount || 0,
            teamPercent: team?.percent || 0, teamName: team?.name || t("pay.teamDefault"),
            teamMemberCount: team?.members?.length || 0, teamShares: [],
            expenseBreakdown: data.expenseBreakdown || [], calculationDetails: data.calculationDetails,
          }];
        });
        setUnpaidShares(debts);
        setSelectedShares(debts.map((share) => share.id));
      } catch (error) {
        if (cancelled) return;
        console.error("Error fetching group debts:", error);
        toast({ title: t("common.error"), description: t("pay.loadGroupDebtsError"), variant: "destructive" });
      } finally {
        if (!cancelled) setIsLoadingShares(false);
      }
    };
    void fetchGroupShares();
    return () => { cancelled = true; };
  }, [isGroupPayment, groupMemberIds, members, groupId, refreshTrigger]);

  useEffect(() => {
    if (isGroupPayment) return;
    let cancelled = false;
    if (!selectedMemberId) {
      setIsLoadingShares(false);
      setUnpaidShares([]);
      setSelectedShares([]);
      setRatingTargets([]);
      setRatedMatchIds(new Set());
      return;
    }

    const fetchUnpaidShares = async () => {
      setIsLoadingShares(true);
      setUnpaidShares([]); // Clear previous results
      try {
        const threeDaysAgo = Date.now() - 3 * 24 * 60 * 60 * 1000;
        const selectedMember = members.find((m) => m.id === selectedMemberId);

        // Run independent queries in parallel (ratings + pending shares + manual paid shares + optional exempt recent matches)
        const ratingsQuery = query(
          collectionGroup(db, "ratings"),
          where("ratedByMemberId", "==", selectedMemberId)
        );
        const sharesQuery = query(
          collectionGroup(db, "shares"), where("groupId", "==", groupId),
          where("memberId", "==", selectedMemberId),
          where("status", "==", "PENDING")
        );
        const manualPaidQuery = query(
          collectionGroup(db, "shares"), where("groupId", "==", groupId),
          where("memberId", "==", selectedMemberId),
          where("status", "==", "PAID"),
          where("channel", "==", "MANUAL")
        );
        const recentMatchesQuery = selectedMember?.isExemptFromPayment
          ? query(
              collection(db, "matches"),
              where("groupId", "==", groupId),
              where("status", "==", "PUBLISHED"),
              where("date", ">=", Timestamp.fromMillis(threeDaysAgo))
            )
          : null;

        const [ratingsSnapshot, sharesSnapshot, manualPaidSnapshot, recentMatchesSnapshot] = await Promise.all([
          getDocs(ratingsQuery),
          getDocs(sharesQuery),
          getDocs(manualPaidQuery),
          recentMatchesQuery ? getDocs(recentMatchesQuery) : Promise.resolve(null),
        ]);

        const ratedMatchSet = new Set<string>();
        ratingsSnapshot.forEach((docSnap) => {
          const matchId = docSnap.ref.parent.parent?.id;
          if (matchId) ratedMatchSet.add(matchId);
        });
        if (cancelled) return;
        setRatedMatchIds(ratedMatchSet);

        // Extract unique matchIds across BOTH pending and manual-paid shares in one pass
        const allMatchIds = new Set<string>();
        sharesSnapshot.docs.forEach((shareDoc) => {
          const shareData = shareDoc.data();
          const matchId = shareData.matchId || shareDoc.ref.parent.parent?.id;
          if (matchId && !ratedMatchSet.has(matchId)) allMatchIds.add(matchId);
        });
        manualPaidSnapshot.docs.forEach((shareDoc) => {
          const shareData = shareDoc.data();
          const matchId = shareData.matchId || shareDoc.ref.parent.parent?.id;
          if (matchId && !ratedMatchSet.has(matchId)) allMatchIds.add(matchId);
        });

        // Helper: Chunk array for Firestore 'in' query limit (max 30)
        const chunkArray = <T,>(arr: T[], size: number): T[][] =>
          Array.from({ length: Math.ceil(arr.length / size) }, (_, i) =>
            arr.slice(i * size, i * size + size)
          );

        // Batch fetch all needed match docs in parallel
        const matchesMap = new Map<string, any>();
        const matchChunks = chunkArray(Array.from(allMatchIds), 30);
        if (matchChunks.length > 0) {
          const chunkSnapshots = await Promise.all(
            matchChunks.map((chunk) =>
              getDocs(query(collection(db, "matches"), where(documentId(), "in", chunk)))
            )
          );
          if (cancelled) return;
          for (const snap of chunkSnapshots) {
            snap.docs.forEach((docSnap) => {
              const data = docSnap.data();
              if (groupIdOf(data) === groupId && data.status === "PUBLISHED" && !data.isDeleted) {
                matchesMap.set(docSnap.id, data);
              }
            });
          }
        }

        // Map PENDING shares to match data
        const pendingShares: Share[] = [];
        sharesSnapshot.docs.forEach((shareDoc) => {
          const shareData = shareDoc.data();
          const matchId = shareData.matchId || shareDoc.ref.parent.parent?.id;

          if (!matchId || ratedMatchSet.has(matchId)) return;

          const matchData = matchesMap.get(matchId);
          if (!matchData) return;

          const teamConfig = matchData.teamsConfig?.find(
            (t: { id: string }) => t.id === shareData.teamId
          );
          const dateObj = matchData.date;
          const formattedDate = dateObj?.toDate
            ? formatMatchDateTime(dateObj, lang)
            : t("common.unknown");

          pendingShares.push({
            id: shareDoc.id,
            matchId: matchId,
            amount: shareData.amount,
            matchDate: formattedDate,
            teamId: shareData.teamId,
            status: shareData.status || "PENDING",
            channel: shareData.channel,
            matchTotalAmount: matchData.totalAmount || 0,
            teamPercent: teamConfig?.percent || 0,
            teamName: teamConfig?.name || t("pay.teamDefault"),
            teamMemberCount: teamConfig?.members?.length || 0,
            teamShares: [],
            expenseBreakdown: shareData.expenseBreakdown || [],
            calculationDetails: shareData.calculationDetails,
          });
        });

        // Map MANUAL shares
        const manualPaidShares: Share[] = [];

        manualPaidSnapshot.docs.forEach((shareDoc) => {
          const shareData = shareDoc.data();
          const matchId = shareData.matchId || shareDoc.ref.parent.parent?.id;

          if (!matchId || ratedMatchSet.has(matchId)) return;

          const matchData = matchesMap.get(matchId);
          if (!matchData) return;

          const dateObj = matchData.date;
          const matchDateMs = dateObj?.toDate
            ? dateObj.toDate().getTime()
            : new Date(dateObj).getTime();

          if (isNaN(matchDateMs) || matchDateMs < threeDaysAgo) return;

          const teamConfig = matchData.teamsConfig?.find(
            (t: { id: string }) => t.id === shareData.teamId
          );
          const formattedDate = dateObj?.toDate
            ? formatMatchDateTime(dateObj, lang)
            : t("common.unknown");

          manualPaidShares.push({
            id: shareDoc.id,
            matchId,
            amount: shareData.amount,
            matchDate: formattedDate,
            teamId: shareData.teamId,
            status: "PAID",
            channel: shareData.channel,
            matchTotalAmount: matchData.totalAmount || 0,
            teamPercent: teamConfig?.percent || 0,
            teamName: teamConfig?.name || t("pay.teamDefault"),
            teamMemberCount: teamConfig?.members?.length || 0,
            teamShares: [],
            expenseBreakdown: shareData.expenseBreakdown || [],
            calculationDetails: shareData.calculationDetails,
          });
        });

        // 7. Add rating-only entries for exempt members (reuses parallel recentMatchesSnapshot)
        const ratingOnlyShares: Share[] = [];

        if (selectedMember?.isExemptFromPayment && recentMatchesSnapshot) {
          const existingMatchIds = new Set(
            [...pendingShares, ...manualPaidShares].map((s) => s.matchId)
          );

          recentMatchesSnapshot.docs.forEach((matchDoc) => {
            const matchData = matchDoc.data();

            if (
              matchData.isDeleted ||
              existingMatchIds.has(matchDoc.id) ||
              ratedMatchSet.has(matchDoc.id)
            ) {
              return;
            }

            const teamFound = (matchData.teamsConfig || []).find((team: any) =>
              (team.members || []).some(
                (member: any) => member.id === selectedMemberId
              )
            );

            if (!teamFound) return;

            const dateObj = matchData.date;
            const formattedDate = dateObj?.toDate
              ? formatMatchDateTime(dateObj, lang)
              : t("common.unknown");

            ratingOnlyShares.push({
              id: `${matchDoc.id}-rating-${selectedMemberId}`,
              matchId: matchDoc.id,
              amount: 0,
              matchDate: formattedDate,
              teamId: teamFound.id,
              status: "PAID",
              channel: "EXEMPT",
              isRatingOnly: true,
              ratingOnlyReason: t("pay.exemptReason"),
              matchTotalAmount: matchData.totalAmount || 0,
              teamPercent: teamFound.percent || 0,
              teamName: teamFound.name || t("pay.teamDefault"),
              teamMemberCount: teamFound.members?.length || 0,
              teamShares: [],
              calculationDetails: undefined,
            });
          });
        }

        // Include payable shares (PENDING with amount > 0) and rating-only shares for exempt members
        const allShares = [
          ...pendingShares.filter(
            (share) => share.status === "PENDING" && (Number(share.amount) || 0) > 0
          ),
          ...ratingOnlyShares,
        ];

        if (cancelled) return;
        setUnpaidShares(allShares);
        // Automatically select only truly payable shares (never select 0 VND or rating-only shares)
        const payableIds = allShares
          .filter((share) => share.status === "PENDING" && !share.isRatingOnly && (Number(share.amount) || 0) > 0)
          .map((share) => share.id);
        setSelectedShares(payableIds);
        setExpandedItems([]);
      } catch (error) {
        if (cancelled) return;
        console.error("Error fetching unpaid shares:", error);
        toast({
          variant: "destructive",
          title: t("common.error"),
          description: t("pay.loadDebtsError"),
        });
      } finally {
        if (!cancelled) setIsLoadingShares(false);
      }
    };

    void fetchUnpaidShares();
    return () => { cancelled = true; };
  }, [selectedMemberId, members, isGroupPayment, groupId, refreshTrigger]);

  const clearPaymentSelection = () => {
    setUnpaidShares([]);
    setSelectedShares([]);
    setExpandedItems([]);
  };

  const handlePaymentModeChange = (enabled: boolean) => {
    if (isCreatingPayment) return;
    clearPaymentSelection();
    setIsGroupPayment(enabled);
    setGroupMemberIds(enabled && members.some((member) => member.id === selectedMemberId) ? [selectedMemberId] : []);
  };

  const handleMemberChange = (memberId: string) => {
    if (isCreatingPayment || (!isGroupPayment && memberId === selectedMemberId)) return;
    clearPaymentSelection();
    if (isGroupPayment) {
      setGroupMemberIds((prev) => prev.includes(memberId) ? prev.filter((id) => id !== memberId) : [...prev, memberId]);
      return;
    }
    setSelectedMemberId(memberId);
    localStorage.setItem(scopedKey("lastSelectedMemberId", groupId), memberId);
    const foundMem = members.find((m) => m.id === memberId);
    if (foundMem?.name) {
      localStorage.setItem(scopedKey("lastSelectedMemberName", groupId), foundMem.name);
    }
  };

  const handleViewTeamDetails = async (share: Share) => {
    if (!selectedMemberId && !isGroupPayment) return;
    setIsLoadingDetails(true);
    setDetailedTeamShares([]);
    try {
      const teamSharesQuery = query(
        collection(db, "matches", share.matchId, "shares"),
        where("teamId", "==", share.teamId)
      );
      const teamSharesSnapshot = await getDocs(teamSharesQuery);
      if (teamSharesSnapshot.empty) return;

      const teamSharesData = teamSharesSnapshot.docs.map((doc) => doc.data());
      const memberIds = teamSharesData.map((s) => s.memberId);

      // Chunk memberIds to handle Firestore 'in' query limit of 30
      const chunk = (arr: string[], size: number) =>
        Array.from({ length: Math.ceil(arr.length / size) }, (_, i) =>
          arr.slice(i * size, i * size + size)
        );
      const memberIdChunks = chunk(memberIds, 30);
      const membersMap = new Map();

      for (const idChunk of memberIdChunks) {
        const membersQuery = query(
          collection(db, "members"),
          where(documentId(), "in", idChunk)
        );
        const membersSnapshot = await getDocs(membersQuery);
        membersSnapshot.forEach((doc) => {
          if (groupIdOf(doc.data()) === groupId) membersMap.set(doc.id, doc.data().name);
        });
      }

      const formattedTeamShares: TeamShareInfo[] = teamSharesData
        .map((s) => ({
          memberId: s.memberId,
          memberName: membersMap.get(s.memberId) || t("common.unknown"),
          amount: s.amount,
          reason: s.calculationDetails?.reason,
          isCurrentUser: s.memberId === (share.memberId || selectedMemberId),
        }))
        .sort((a, b) => b.amount - a.amount);

      setDetailedTeamShares(formattedTeamShares);
    } catch (error) {
      console.error("Error fetching team details:", error);
      toast({
        title: t("common.error"),
        description: t("pay.loadTeamDetailsError"),
        variant: "destructive",
      });
    } finally {
      setIsLoadingDetails(false);
    }
  };

  const totalAmount = useMemo(() => {
    return unpaidShares
      .filter(
        (share) =>
          selectedShares.includes(share.id) &&
          share.status === "PENDING" &&
          !share.isRatingOnly
      )
      .reduce((total, share) => total + share.amount, 0);
  }, [selectedShares, unpaidShares]);

  const hasRatingOnlyShares = useMemo(
    () =>
      unpaidShares.some(
        (share) => share.isRatingOnly || share.channel === "MANUAL"
      ),
    [unpaidShares]
  );

  const canProceedToRating = useMemo(() => {
    const payableSelected = unpaidShares.some(
      (share) =>
        selectedShares.includes(share.id) &&
        share.status === "PENDING" &&
        !share.isRatingOnly
    );
    const ratingOnlyAvailable = unpaidShares.some(
      (share) =>
        selectedShares.includes(share.id) &&
        (share.isRatingOnly || share.channel === "MANUAL")
    );
    return payableSelected || ratingOnlyAvailable;
  }, [selectedShares, unpaidShares]);

  const selectedPeopleCount = new Set(unpaidShares
    .filter((share) => selectedShares.includes(share.id))
    .map((share) => share.memberId)).size;

  const handleShareSelection = (shareId: string) => {
    setSelectedShares((prev) =>
      prev.includes(shareId)
        ? prev.filter((id) => id !== shareId)
        : [...prev, shareId]
    );
  };

  const handleSelectAll = () => {
    const selectableIds = unpaidShares
      .filter(
        (share) =>
          share.status === "PENDING" ||
          share.isRatingOnly ||
          share.channel === "MANUAL"
      )
      .map((share) => share.id);
    if (selectedShares.length === selectableIds.length) {
      setSelectedShares([]);
    } else {
      setSelectedShares(selectableIds);
    }
  };

  // [RATING_FLOW_DISABLED] — Original handleProceedToRating commented out.
  // To re-enable rating flow, uncomment this and revert handlePayment below.
  // const handleProceedToRating = () => {
  //   const payableSelectedShares = unpaidShares.filter(
  //     (share) =>
  //       selectedShares.includes(share.id) &&
  //       share.status === "PENDING" &&
  //       !share.isRatingOnly
  //   );
  //   const ratingOnlyShares = unpaidShares.filter(
  //     (share) =>
  //       selectedShares.includes(share.id) &&
  //       (share.isRatingOnly || share.channel === "MANUAL")
  //   );
  //   const combinedTargetsMap = new Map<string, Share>();
  //   [...payableSelectedShares, ...ratingOnlyShares].forEach((share) => {
  //     combinedTargetsMap.set(share.id, share);
  //   });
  //   const combinedTargets = Array.from(combinedTargetsMap.values());
  //   if (combinedTargets.length === 0) {
  //     toast({
  //       title: "Không có trận để đánh giá",
  //       description:
  //         "Bạn chưa chọn khoản thanh toán và không có trận nào được đánh dấu đã trả/miễn phí.",
  //       variant: "destructive",
  //     });
  //     return;
  //   }
  //   setRatingTargets(combinedTargets);
  //   setIsRating(true);
  // };

  // [RATING_FLOW_DISABLED] — Direct payment without rating step
  const handlePayment = async () => {
    if (isLoadingShares || isCreatingPayment) return;
    const payableShareIds = selectedShares.filter((id) => {
      const share = unpaidShares.find((s) => s.id === id);
      return (
        share &&
        share.status === "PENDING" &&
        !share.isRatingOnly &&
        share.amount > 0
      );
    });

    if (payableShareIds.length === 0) {
      toast({
        title: t("pay.noSelectionTitle"),
        description: t("pay.noSelectionDesc"),
        variant: "destructive",
      });
      return;
    }

    setIsCreatingPayment(true);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (auth?.currentUser?.getIdToken) {
        try { headers.Authorization = `Bearer ${await auth.currentUser.getIdToken()}`; } catch {}
      }
      const response = await fetch(`${apiBaseUrl}/create-payment-link`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          groupId,
          ...(isGroupPayment
            ? { sharePaths: payableShareIds, memberIds: groupMemberIds, memberId: groupMemberIds[0] }
            : { shareIds: payableShareIds, memberId: selectedMemberId }),
          ratings: [], // [RATING_FLOW_DISABLED] — no ratings sent
        }),
      });

      const raw = await response.text();
      let data: any = null;
      try {
        data = raw ? JSON.parse(raw) : null;
      } catch (err) {
        console.error("Invalid JSON from server:", raw);
        throw new Error(t("pay.invalidJsonError"));
      }

      if (!response.ok) {
        if (data?.error?.includes("changed")) {
          toast({
            title: t("pay.dataChangedTitle"),
            description: t("pay.dataChangedDesc"),
          });
          triggerRefresh();
          return;
        }
        throw new Error(data?.error || t("pay.requestFailed"));
      }

      if (data.checkoutUrl) {
        setCheckoutModal({
          open: true,
          checkoutUrl: data.checkoutUrl,
          orderCode: data.orderCode,
          amount: totalAmount,
          returnUrl: data.returnUrl,
        });
      } else {
        throw new Error(t("pay.noPaymentUrl"));
      }
    } catch (error) {
      console.error("Error creating payment link:", error);
      if (error instanceof Error && error.message.includes("changed")) {
        triggerRefresh();
      }
      toast({
        title: t("common.error"),
        description: t("pay.createLinkError", {
          msg: error instanceof Error ? error.message : t("pay.unknownError"),
        }),
        variant: "destructive",
      });
    } finally {
      setIsCreatingPayment(false);
    }
  };

  const handleRatingComplete = async (ratings: any[]) => {
    const payableShareIds = selectedShares.filter((id) => {
      const share = unpaidShares.find((s) => s.id === id);
      return (
        share &&
        share.status === "PENDING" &&
        !share.isRatingOnly &&
        share.amount > 0
      );
    });

    setIsCreatingPayment(true);
    try {
      const postJson = async (path: string, payload: any) => {
        const response = await fetch(`${apiBaseUrl}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        const raw = await response.text();
        let data: any = null;
        try {
          data = raw ? JSON.parse(raw) : null;
        } catch (err) {
          console.error("Invalid JSON from server:", raw);
          throw new Error(t("pay.invalidJsonError"));
        }

        if (!response.ok) {
          throw new Error(data?.error || t("pay.requestFailed"));
        }
        return data;
      };

      if (payableShareIds.length === 0) {
        // Gửi đánh giá trực tiếp vào Firestore nếu không có khoản phải trả
        await Promise.all(
          ratings.map(async (rating) => {
            const { matchId, ratedByMemberId, playerRatings, mvpPlayerId } =
              rating;
            if (!matchId || !ratedByMemberId || !mvpPlayerId) return;
            const ratingRef = collection(db, "matches", matchId, "ratings");
            await addDoc(ratingRef, {
              ratedByMemberId,
              playerRatings,
              mvpPlayerId,
              createdAt: serverTimestamp(),
              channel: "DIRECT_CLIENT",
            });
          })
        );
        // Loại bỏ các trận đã đánh giá khỏi danh sách
        const ratedIds = new Set(ratings.map((r) => r.matchId));
        setRatedMatchIds((prev) => {
          const next = new Set(prev);
          ratedIds.forEach((id) => id && next.add(id));
          return next;
        });
        setUnpaidShares((prev) =>
          prev.filter((share) => !ratedIds.has(share.matchId))
        );
        setSelectedShares((prev) =>
          prev.filter((id) => {
            const share = unpaidShares.find((s) => s.id === id);
            return share ? !ratedIds.has(share.matchId) : false;
          })
        );
        toast({
          title: t("pay.ratingSentTitle"),
          description: t("pay.ratingSentDesc"),
        });
      } else {
        const paymentLinkData = await postJson("/create-payment-link", {
          groupId,
          shareIds: payableShareIds,
          memberId: selectedMemberId,
          ratings,
        });

        if (paymentLinkData.checkoutUrl) {
          setCheckoutModal({
            open: true,
            checkoutUrl: paymentLinkData.checkoutUrl,
            orderCode: paymentLinkData.orderCode,
            amount: totalAmount,
            returnUrl: paymentLinkData.returnUrl,
          });
        } else {
          throw new Error(t("pay.noPaymentUrl"));
        }
      }
    } catch (error) {
      console.error("Error creating payment link:", error);
      toast({
        title: t("common.error"),
        description: t("pay.processRequestError", {
          msg: error instanceof Error ? error.message : t("pay.unknownError"),
        }),
        variant: "destructive",
      });
    } finally {
      setIsCreatingPayment(false);
      setRatingTargets([]);
      setIsRating(false); // Go back to selection screen
    }
  };

  const handleNotificationToggle = async (enabled: boolean) => {
    if (!selectedMemberId) return;

    setIsUpdatingNotification(true);

    try {
      if (enabled) {
        const token = await ensureNotificationToken(selectedMemberId, groupId);
        if (token) {
          setCurrentToken(token);
          setIsNotificationEnabled(true);
          toast({
            title: "Thành công",
            description: "Bạn đã bật nhận thông báo.",
          });
        } else {
          // User denied permission or something went wrong
          toast({
            title: "Lỗi",
            description:
              "Không thể bật thông báo. Vui lòng cấp quyền trong cài đặt trình duyệt.",
            variant: "destructive",
          });
          setIsNotificationEnabled(false); // Keep switch off
        }
      } else {
        await removeNotificationToken(currentToken, groupId);
        setIsNotificationEnabled(false);
        setCurrentToken(null);
        toast({
          title: "Đã tắt thông báo",
          description: "Bạn sẽ không nhận được thông báo đẩy nữa.",
          variant: "destructive",
        });
      }
    } catch (error) {
      console.error("Error updating notification preference:", error);
      toast({
        title: "Lỗi",
        description: "Không thể cập nhật cài đặt thông báo.",
        variant: "destructive",
      });
    } finally {
      setIsUpdatingNotification(false);
    }
  };

  return (
    <PublicPageShell
      backTo={groupPath("public")}
      currentSubPath="public/pay"
      maxWidth="4xl"
    >
      <div className="max-w-2xl mx-auto space-y-4">
        <PWAInstallPrompt
          variant="banner"
          className="bg-card text-card-foreground border shadow-sm"
        />
        <Card className="shadow-card animate-fade-up">
          <CardHeader className="text-center px-4 pt-6 sm:px-6 sm:pt-8">
            <div className="mx-auto mb-4 h-14 w-14 sm:h-16 sm:w-16 rounded-full bg-primary flex items-center justify-center shadow-card animate-pop-in">
              <Users className="h-7 w-7 sm:h-8 sm:w-8 text-primary-foreground" />
            </div>
            <CardTitle className="text-2xl sm:text-3xl">
              {t("pay.pageTitle")}
            </CardTitle>
            <CardDescription className="text-sm sm:text-base mt-1 sm:mt-2">
              {t("pay.pageSubtitle")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 sm:space-y-6 px-4 pb-4 sm:px-6 sm:pb-6">
            {/* [RATING_FLOW_DISABLED] — Rating screen commented out.
            {isRating ? (
              <Rating
                sharesToRate={ratingTargets}
                onRatingComplete={handleRatingComplete}
                ratedByMemberId={selectedMemberId}
              />
            ) : ( */}
            {(
              <>
                <PWAInstallPrompt
                  variant="button"
                  className="w-full h-10 bg-indigo-600 hover:bg-indigo-700 text-white border-0 hover:text-white"
                />

                {/* [RATING_FLOW_DISABLED] — Top Payers Card hidden
                <Card>
                  <CardHeader>
                    <CardTitle className="text-lg flex items-center gap-2">
                      <BarChart className="h-5 w-5" />
                      Top 3 người trả nhiều nhất
                    </CardTitle>
                    <CardDescription>
                      Tổng hợp từ tất cả các trận đấu đã diễn ra.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {isLoadingStats ? (
                      <div className="flex justify-center items-center p-4 h-24">
                        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                      </div>
                    ) : topPayers.length > 0 ? (
                      <ul className="space-y-4">
                        {topPayers.map((payer, index) => (
                          <li
                            key={payer.name + index}
                            className="flex items-center justify-between"
                          >
                            <div className="flex items-center gap-3">
                              <span
                                className={cn(
                                  "flex items-center justify-center w-8 h-8 rounded-full font-bold text-card-foreground",
                                  index === 0 && "bg-yellow-400",
                                  index === 1 && "bg-gray-300",
                                  index === 2 && "bg-yellow-600/70"
                                )}
                              >
                                {index + 1}
                              </span>
                              <p className="font-medium">{payer.name}</p>
                            </div>
                            <p className="font-bold text-lg">
                              {payer.total.toLocaleString()} VND
                            </p>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-muted-foreground text-center p-4 h-24 flex items-center justify-center">
                        Chưa có dữ liệu thanh toán.
                      </p>
                    )}
                  </CardContent>
                </Card>
                */}

                {linkedOpponent ? (
                  <p className="rounded-lg border p-3 text-base font-semibold">{linkedOpponent.name}</p>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                      <Label htmlFor="group-payment">{t("pay.groupPayLabel")}</Label>
                      <Switch id="group-payment" checked={isGroupPayment} onCheckedChange={handlePaymentModeChange} disabled={isCreatingPayment} />
                    </div>
                    <div className="space-y-2">
                      <Label
                        htmlFor="member-selector"
                        className="text-base font-semibold text-foreground"
                      >
                        {isGroupPayment ? t("pay.step1Group") : t("pay.step1Single")}
                      </Label>
                      <Popover
                        open={isComboboxOpen}
                        onOpenChange={setIsComboboxOpen}
                      >
                        <PopoverTrigger asChild>
                          <Button
                            id="member-selector"
                            variant={(isGroupPayment ? groupMemberIds.length > 0 : selectedMemberId) ? "secondary" : "outline"}
                            role="combobox"
                            aria-expanded={isComboboxOpen}
                            className="w-full justify-between h-12 text-base"
                            disabled={isLoadingMembers || isCreatingPayment}
                          >
                            {isGroupPayment
                              ? t("pay.selectedPeopleCount", { count: groupMemberIds.length })
                              : selectedMemberId
                              ? (() => {
                                  const m = members.find((member) => member.id === selectedMemberId);
                                  if (!m) return t("pay.selectYourNamePlaceholder");
                                  return (
                                    <span className="flex items-center gap-2 min-w-0 truncate">
                                      <MemberAvatar name={m.name} avatarUrl={m.avatarUrl} size="xs" />
                                      <span className="truncate">
                                        {m.nickname ? `${m.name} (${m.nickname})` : m.name}
                                      </span>
                                    </span>
                                  );
                                })()
                              : t("pay.selectYourNamePlaceholder")}
                            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-[--radix-popover-trigger-width] p-0">
                          <Command
                            filter={(value, search) => {
                              const normalizedValue = removeDiacritics(
                                value.toLowerCase()
                              );
                              const normalizedSearch = removeDiacritics(
                                search.toLowerCase()
                              );
                              return normalizedValue.includes(normalizedSearch)
                                ? 1
                                : 0;
                            }}
                          >
                            <CommandInput placeholder={t("pay.searchMemberPlaceholder")} />
                            <CommandList>
                              <CommandEmpty>
                                {t("pay.noMemberFound")}
                              </CommandEmpty>
                              <CommandGroup>
                                {selectableMembers.map((member) => (
                                  <CommandItem
                                    key={member.id}
                                    value={`${member.name} ${member.nickname || ""}`}
                                    aria-label={
                                      isGroupPayment
                                        ? `${member.name}${member.nickname ? ` (${member.nickname})` : ""}, ${groupMemberIds.includes(member.id) ? t("pay.selectedLabel") : t("pay.notSelectedLabel")}`
                                        : `${member.name}${member.nickname ? ` (${member.nickname})` : ""}`
                                    }
                                    onSelect={() => {
                                      handleMemberChange(member.id);
                                      if (!isGroupPayment) setIsComboboxOpen(false);
                                    }}
                                    className="flex items-center py-2"
                                  >
                                    <Check
                                      className={`mr-2 h-4 w-4 shrink-0 ${
                                        (isGroupPayment ? groupMemberIds.includes(member.id) : selectedMemberId === member.id)
                                          ? "opacity-100"
                                          : "opacity-0"
                                      }`}
                                    />
                                    <MemberAvatar
                                      name={member.name}
                                      avatarUrl={member.avatarUrl}
                                      size="sm"
                                      className="mr-2"
                                    />
                                    <div className="flex flex-col min-w-0 text-left">
                                      <span className="font-medium truncate">{member.name}</span>
                                      {member.nickname && (
                                        <span className="text-xs text-muted-foreground truncate">
                                          {member.nickname}
                                        </span>
                                      )}
                                    </div>
                                  </CommandItem>
                                ))}
                              </CommandGroup>
                            </CommandList>
                          </Command>
                        </PopoverContent>
                      </Popover>
                      {isGroupPayment && groupMemberIds.length > 0 && (
                        <p className="text-sm text-muted-foreground">
                          {members.filter((member) => groupMemberIds.includes(member.id)).map((member) => member.nickname ? `${member.name} (${member.nickname})` : member.name).join(", ")}
                        </p>
                      )}
                    </div>
                  </>
                )}

                {activeHistoryMemberIds.length > 0 && (
                  <div className="space-y-4">
                    {/* Compact member payment summary */}
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="rounded-xl border border-border bg-muted/40 p-3">
                        <p className="text-[11px] font-medium text-muted-foreground">
                          {t("payHistory.summaryUnpaid")}
                        </p>
                        <p className="text-base sm:text-lg font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                          {isLoadingShares ? "—" : `${unpaidPayableTotal.toLocaleString(intlLocale)}đ`}
                        </p>
                        {!isLoadingShares && (
                          <p className="text-[10px] text-muted-foreground">
                            {t("payHistory.itemsCount", { count: unpaidPayableShares.length })}
                          </p>
                        )}
                      </div>
                      <div className="rounded-xl border border-border bg-muted/40 p-3">
                        <p className="text-[11px] font-medium text-muted-foreground">
                          {t("payHistory.summaryPaid")}
                        </p>
                        <p className="text-base sm:text-lg font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
                          {historyLoaded ? `${historySummary.paidTotalVnd.toLocaleString(intlLocale)}đ` : "—"}
                        </p>
                        {historyLoaded && (
                          <p className="text-[10px] text-muted-foreground">
                            {t("payHistory.itemsCount", { count: historySummary.paidCount })}
                          </p>
                        )}
                      </div>
                    </div>

                    <Tabs
                      value={activePayTab}
                      onValueChange={(v) => setActivePayTab(v === "history" ? "history" : "unpaid")}
                    >
                      <TabsList className="grid w-full grid-cols-2">
                        <TabsTrigger value="unpaid" className="gap-1.5 text-xs sm:text-sm">
                          <span>{t("payHistory.tabUnpaid")}</span>
                          {!isLoadingShares && (
                            <span className="rounded-full bg-background/70 px-1.5 py-0 text-[10px] font-semibold tabular-nums">
                              {unpaidPayableShares.length}
                            </span>
                          )}
                        </TabsTrigger>
                        <TabsTrigger value="history" className="gap-1.5 text-xs sm:text-sm">
                          <span>{t("payHistory.tabHistory")}</span>
                          {historyLoaded && (
                            <span className="rounded-full bg-background/70 px-1.5 py-0 text-[10px] font-semibold tabular-nums">
                              {historySummary.paidCount}
                            </span>
                          )}
                        </TabsTrigger>
                      </TabsList>

                      <TabsContent value="unpaid" className="mt-4 space-y-4">
                {isLoadingShares && (
                  <div className="flex justify-center items-center h-40">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                  </div>
                )}

                {!isLoadingShares &&
                  (isGroupPayment ? groupMemberIds.length > 0 : selectedMemberId) &&
                  unpaidShares.length === 0 && (
                    <div className="text-center p-8 bg-gradient-card rounded-xl border space-y-2">
                      <h3 className="text-lg font-semibold">{t("pay.awesomeTitle")}</h3>
                      <p className="text-muted-foreground">
                        {isGroupPayment ? t("pay.groupNoDebtsDesc") : t("pay.singleNoDebtsDesc")}
                      </p>
                      {historyLoaded && historySummary.paidCount > 0 && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="mt-2"
                          onClick={() => setActivePayTab("history")}
                        >
                          {t("payHistory.viewHistoryBtn", { count: historySummary.paidCount })}
                        </Button>
                      )}
                      {/* [RATING_FLOW_DISABLED] — Rating-only button hidden
                      {hasRatingOnlyShares && (
                        <Button
                          className="mt-4"
                          variant="secondary"
                          onClick={handleProceedToRating}
                          disabled={isCreatingPayment}
                        >
                          <Star className="mr-2 h-4 w-4" />
                          Gửi đánh giá trận đã trả/miễn phí
                        </Button>
                      )}
                      */}
                    </div>
                  )}

                {!isLoadingShares && unpaidShares.length > 0 && (
                  <div>
                    <div className="mb-4">
                      <div className="flex items-center justify-between">
                        <h3 className="text-base sm:text-lg font-semibold">
                          {isGroupPayment ? t("pay.groupDebtsTitle") : usesTeams ? t("pay.matchesToProcessTitle") : t("pay.itemsToPayTitle")}
                        </h3>
                        <Button
                          variant="link"
                          onClick={handleSelectAll}
                          className="text-sm sm:text-base px-2"
                        >
                          {selectedShares.length ===
                            unpaidShares.filter(
                              (share) =>
                                share.status === "PENDING" ||
                                share.isRatingOnly ||
                                share.channel === "MANUAL"
                            ).length && selectedShares.length > 0
                            ? t("pay.unselectAllMatches")
                            : t("pay.selectAllMatches")}
                        </Button>
                      </div>
                    </div>
                    <div className="space-y-2 sm:space-y-3 p-1">
                      <Accordion
                        type="multiple"
                        className="w-full space-y-2 sm:space-y-3"
                        value={expandedItems}
                        onValueChange={setExpandedItems}
                      >
                        {unpaidShares.map((share) => (
                          <Card
                            key={share.id}
                            className="overflow-hidden bg-card hover:bg-muted/50 transition-colors"
                          >
                            <div className="flex items-center p-3 sm:p-4">
                              <Checkbox
                                checked={selectedShares.includes(share.id)}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleShareSelection(share.id);
                                }}
                                className="mr-3 sm:mr-4 h-5 w-5"
                              />
                              <AccordionItem
                                value={share.id}
                                className="border-b-0 flex-1"
                              >
                                <AccordionTrigger className="p-0 hover:no-underline">
                                  <div className="flex-1 flex justify-between items-center pr-2 sm:pr-4">
                                    <div>
                                      <p className="font-medium text-sm sm:text-base text-left">
                                        {isGroupPayment && (
                                          <span className="inline-flex items-center gap-1.5 text-sm text-primary mb-0.5">
                                            <MemberAvatar
                                              name={share.memberName || ""}
                                              avatarUrl={members.find((m) => m.id === share.memberId)?.avatarUrl}
                                              size="xs"
                                            />
                                            <span>{share.memberName}</span>
                                          </span>
                                        )}
                                        {t("pay.matchOnDate", { date: share.matchDate })}
                                      </p>
                                      <div className="flex flex-wrap items-center gap-2 mt-1">
                                        {share.status === "PAID" &&
                                          share.channel === "MANUAL" && (
                                            <Badge
                                              variant="outline"
                                              className="border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300"
                                            >
                                              {usesTeams ? t("pay.manualPaidRatingOnly") : t("pay.manualPaid")}
                                            </Badge>
                                          )}
                                        {share.isRatingOnly && (
                                          <Badge
                                            variant="secondary"
                                            className="bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300"
                                          >
                                            {usesTeams ? t("pay.exemptRatingOnly") : t("pay.exemptOnly")}
                                          </Badge>
                                        )}
                                      </div>
                                    </div>
                                    <span className="font-semibold text-base sm:text-lg">
                                      {share.amount.toLocaleString(intlLocale)}{" "}
                                      <span className="text-xs sm:text-sm font-normal text-muted-foreground">
                                        VND
                                      </span>
                                    </span>
                                  </div>
                                </AccordionTrigger>
                                <AccordionContent className="pt-3 sm:pt-4 pb-1 pr-1">
                                  <div className="space-y-3 text-xs sm:text-sm text-muted-foreground p-3 sm:p-4 bg-background rounded-lg border">
                                    {/* Match Summary */}
                                    <div>
                                      <h4 className="font-semibold text-foreground mb-2 flex items-center gap-2 text-sm sm:text-base">
                                        <Info className="h-4 w-4" />
                                        {usesTeams ? t("pay.matchSummaryTitle") : t("pay.sessionCostTitle")}
                                      </h4>
                                      <div className="flex justify-between">
                                        <span>{t("pay.totalCostLabel")}</span>
                                        <span className="font-medium text-foreground">
                                          {share.matchTotalAmount.toLocaleString(intlLocale)}
                                          đ
                                        </span>
                                      </div>
                                      {usesTeams && <>
                                      <div className="flex justify-between">
                                        <span>
                                          {t("pay.teamShareLabel", { name: share.teamName, percent: share.teamPercent })}
                                        </span>
                                        <span className="font-medium text-foreground">
                                          {(
                                            (share.matchTotalAmount *
                                              share.teamPercent) /
                                            100
                                          ).toLocaleString(intlLocale)}
                                          đ
                                        </span>
                                      </div>
                                      <div className="flex justify-between text-xs text-muted-foreground mt-1">
                                        <span>{t("pay.teamMemberCountLabel")}</span>
                                        <span>{t("pay.peopleUnit", { count: share.teamMemberCount })}</span>
                                      </div>
                                      </>}
                                    </div>

                                    {/* Enhanced Calculation Details */}
                                    {share.calculationDetails && (
                                      <div>
                                        <h4 className="font-semibold text-foreground my-2 flex items-center gap-2 text-sm sm:text-base">
                                          <Users className="h-4 w-4" />
                                          {t("pay.splitMethodTitle")}
                                        </h4>

                                        {/* Type Badge */}
                                        <div className="flex gap-2 mb-2">
                                          {share.calculationDetails.memberPercent ? (
                                            <Badge variant="default" className="bg-green-600">
                                              {t("pay.fixedPercentBadge", { percent: share.calculationDetails.memberPercent })}
                                            </Badge>
                                          ) : (
                                            <Badge variant="secondary">{t("pay.equalSplitBadge")}</Badge>
                                          )}
                                        </div>

                                        {/* Team Context */}
                                        {usesTeams && share.calculationDetails.teamTotal !== undefined && (
                                          <div className="space-y-1 text-xs sm:text-sm">
                                            <div className="flex justify-between">
                                              <span>{t("pay.teamTotalLabel")}</span>
                                              <span className="font-medium">
                                                {share.calculationDetails.teamTotal.toLocaleString(intlLocale)}đ
                                              </span>
                                            </div>

                                            {share.calculationDetails.totalFixedAmount !== undefined &&
                                              share.calculationDetails.totalFixedAmount > 0 && (
                                                <>
                                                  <div className="flex justify-between text-amber-600">
                                                    <span>{t("pay.fixedAmountLabel")}</span>
                                                    <span className="font-medium">
                                                      {share.calculationDetails.totalFixedAmount.toLocaleString(intlLocale)}đ
                                                    </span>
                                                  </div>
                                                  <div className="flex justify-between">
                                                    <span>
                                                      {t("pay.remainingSplitLabel", { count: share.calculationDetails.regularMemberCount || 0 })}
                                                    </span>
                                                    <span className="font-medium">
                                                      {(
                                                        share.calculationDetails.remainingAmount || 0
                                                      ).toLocaleString(intlLocale)}đ
                                                    </span>
                                                  </div>
                                                </>
                                              )}
                                          </div>
                                        )}

                                        {share.calculationDetails.reason && (
                                          <div className="flex justify-between text-amber-600 italic mt-2 text-xs sm:text-sm">
                                            <span>{t("pay.reasonLabel")}</span>
                                            <span className="font-medium">
                                              {share.calculationDetails.reason}
                                            </span>
                                          </div>
                                        )}
                                      </div>
                                    )}

                                    {/* Expense Breakdown - Always show */}
                                    {share.expenseBreakdown && share.expenseBreakdown.length > 0 && (
                                      <div>
                                        <h4 className="font-semibold text-foreground my-2 flex items-center gap-2 text-sm sm:text-base">
                                          <DollarSign className="h-4 w-4" />
                                          {t("pay.yourExpenseDetailsTitle")}
                                        </h4>
                                        {share.expenseBreakdown.map((expense) => (
                                          <div key={expense.expenseId} className="flex justify-between text-xs sm:text-sm">
                                            <span>{expense.description}:</span>
                                            <span className="font-medium text-foreground">
                                              {expense.amount.toLocaleString(intlLocale)}đ
                                            </span>
                                          </div>
                                        ))}
                                        <hr className="my-2 border-dashed" />
                                        <div className="flex justify-between text-sm sm:text-base font-semibold">
                                          <span>{t("pay.totalLabel")}</span>
                                          <span className="text-primary">
                                            {share.amount.toLocaleString(intlLocale)}đ
                                          </span>
                                        </div>
                                      </div>
                                    )}

                                    {usesTeams && <>
                                    {/* Team Sheet Button */}
                                    <hr className="my-1 sm:my-2 border-dashed" />
                                    <Dialog>
                                      <DialogTrigger asChild>
                                        <Button
                                          variant="outline"
                                          size="sm"
                                          className="w-full mt-2"
                                          onClick={() =>
                                            handleViewTeamDetails(share)
                                          }
                                        >
                                          <UsersRound className="mr-2 h-4 w-4" />
                                          {t("pay.viewTeamLineupBtn")}
                                        </Button>
                                      </DialogTrigger>
                                      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
                                        <DialogHeader>
                                          <DialogTitle>
                                            {t("pay.teamDebtsTitle", { team: share.teamName, date: share.matchDate })}
                                          </DialogTitle>
                                          <DialogDescription>
                                            {t("pay.teamDebtsDesc")}
                                          </DialogDescription>
                                        </DialogHeader>
                                        {isLoadingDetails ? (
                                          <div className="flex justify-center items-center h-40">
                                            <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                                          </div>
                                        ) : (
                                          <Table>
                                            <TableHeader>
                                              <TableRow>
                                                <TableHead>
                                                  {t("pay.colMember")}
                                                </TableHead>
                                                <TableHead>{t("pay.colAmount")}</TableHead>
                                                <TableHead>{t("pay.colReason")}</TableHead>
                                              </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                              {detailedTeamShares.map((s) => (
                                                <TableRow
                                                  key={s.memberId}
                                                  className={
                                                    s.isCurrentUser
                                                      ? "bg-muted/50"
                                                      : ""
                                                  }
                                                >
                                                  <TableCell className="font-medium">
                                                    <div className="flex items-center gap-2">
                                                      <MemberAvatar
                                                        name={s.memberName}
                                                        avatarUrl={members.find((m) => m.id === s.memberId)?.avatarUrl}
                                                        size="xs"
                                                      />
                                                      <span>{s.memberName}</span>
                                                    </div>
                                                  </TableCell>
                                                  <TableCell className="font-semibold">
                                                    {s.amount.toLocaleString(intlLocale)}đ
                                                  </TableCell>
                                                  <TableCell className="text-right italic text-muted-foreground">
                                                    {s.reason}
                                                  </TableCell>
                                                </TableRow>
                                              ))}
                                            </TableBody>
                                          </Table>
                                        )}
                                      </DialogContent>
                                    </Dialog>
                                    </>}
                                  </div>
                                </AccordionContent>
                              </AccordionItem>
                            </div>
                          </Card>
                        ))}
                      </Accordion>
                    </div>

                    {selectedShares.length > 0 && (
                      <div className="mt-4 sm:mt-6 space-y-3 sm:space-y-4">
                        <div className="p-4 sm:p-5 rounded-xl bg-gradient-card border">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-muted-foreground text-sm sm:text-base">
                              {t("pay.grandTotalLabel")}
                            </span>
                            <div className="flex items-baseline gap-1 sm:gap-2 tabular-nums">
                              <DollarSign className="h-5 w-5 sm:h-6 sm:w-6 text-primary" />
                              <span className="text-2xl sm:text-3xl font-bold text-primary">
                                <AnimatedNumber
                                  value={totalAmount}
                                  format={(n) => Math.round(n).toLocaleString(intlLocale)}
                                />
                              </span>
                              <span className="text-sm sm:text-base text-muted-foreground">
                                VND
                              </span>
                            </div>
                          </div>
                        </div>
                        <Button
                          size="lg"
                          className="w-full h-12 text-base sm:h-14 sm:text-lg active:scale-[0.98] transition-transform"
                          onClick={handlePayment}
                          disabled={!canProceedToRating || isCreatingPayment || isLoadingShares}
                        >
                          {isCreatingPayment ? (
                            <>
                              <Loader2 className="h-5 w-5 mr-2 animate-spin" />
                              {t("pay.processingBtn")}
                            </>
                          ) : (
                            <>
                              <CreditCard className="h-5 w-5 mr-2" />
                              {isGroupPayment
                                ? t("pay.paySelectedGroupBtn", { count: selectedPeopleCount })
                                : t("pay.payMatchesBtn", { count: selectedShares.length })}
                            </>
                          )}
                        </Button>
                      </div>
                    )}
                  </div>
                )}
                      </TabsContent>

                      <TabsContent
                        value="history"
                        forceMount
                        className="mt-4 data-[state=inactive]:hidden"
                      >
                        <MemberPaymentHistory
                          groupId={groupId}
                          memberIds={activeHistoryMemberIds}
                          showMemberName={isGroupPayment}
                          refreshKey={refreshTrigger}
                          onSummaryChange={handleHistorySummary}
                        />
                      </TabsContent>
                    </Tabs>
                  </div>
                )}
              </>
            )}
            {/* [RATING_FLOW_DISABLED] — end of original ternary closing was here */}
          </CardContent>
        </Card>

        <PayOSCheckoutDialog
          open={checkoutModal.open}
          onOpenChange={(open) => setCheckoutModal((prev) => ({ ...prev, open }))}
          checkoutUrl={checkoutModal.checkoutUrl}
          orderCode={checkoutModal.orderCode}
          amount={checkoutModal.amount}
          returnUrl={checkoutModal.returnUrl}
          onSuccess={() => {
            toast({
              title: t("pay.paymentSuccessTitle"),
              description: t("pay.paymentSuccessDesc"),
            });
            triggerRefresh();
          }}
        />
      </div>
    </PublicPageShell>
  );
};

export default Pay;
