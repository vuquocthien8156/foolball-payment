import { hasFeature } from "@/lib/features";
import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { useGroupLinkedMember } from "@/hooks/useGroupLinkedMember";
import { MemberAvatar } from "@/components/MemberAvatar";
import { getGroupEmoji, getMatchNoun } from "@/lib/groups";
import { useState, useEffect, useCallback, useMemo, useRef, DragEvent } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Check,
  Loader2,
  Search,
  Users,
  Calendar as CalendarIcon,
  ArrowLeft,
  History,
  RotateCcw,
  Repeat,
  X,
  MapPin,
  Bell,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Sparkles,
} from "lucide-react";
import {
  collection,
  getDocs,
  doc,
  Timestamp,
  query,
  orderBy,
  where,
  onSnapshot,
  limit,
} from "firebase/firestore";
import { useToast } from "@/components/ui/use-toast";
import { db } from "@/lib/firebase";
import { Badge } from "@/components/ui/badge";
import { ensureNotificationToken } from "@/lib/notifications";
import {
  AttendanceBurst,
  AttendanceOverlay,
  BrokenHeartIcon,
  CrackedHeartIcon,
  GlowingHeartIcon,
  HeartWatermark,
  getMemberAnimal,
  prefersReducedMotion,
  type AttendanceEffectEvent,
  type AttendanceTransition,
} from "@/components/AttendanceEffects";
import { postApiJson } from "@/lib/api";
import { MATCH_TZ, getMatchTimeParts, formatMatchDateTime, cn } from "@/lib/utils";
import { useLanguage } from "@/contexts/LanguageContext";
import { PublicPageShell } from "@/components/PublicPageShell";
import {
  EloTier,
  TIER_CONFIG,
  getEloTier,
  balanceTeamsByElo,
} from "@/lib/elo";

// Interfaces
interface Member {
  id: string;
  name: string;
  nickname?: string;
  avatarUrl?: string;
  autoAttendance?: boolean;
  inactive?: boolean;
  isOpponent?: boolean;
  isPriority?: boolean;
  elo?: number;
  eloTier?: EloTier;
  eloRank?: number;
  matchesPlayed?: number;
  wins?: number;
  draws?: number;
  losses?: number;
  winRate?: number;
  recentForm?: string[];
}

interface Match {
  id: string;
  date: Timestamp;
  totalAmount: number;
  isDeleted?: boolean;
  teamCount?: number;
  venueName?: string;
  mapIframe?: string;
  attendanceCloseHours?: number;
  attendanceReminderOnly?: boolean;
  teamsConfig?: {
    id: string;
    name: string;
    members?: { id: string }[];
    memberIds?: string[];
  }[];
}

interface AttendanceRecord {
  timestamp: Timestamp;
  memberName: string;
  userAgent: string;
}

type ActionType = "ATTEND" | "NOT_ATTEND" | "CANCEL_ATTEND" | "CANCEL_NOT_ATTEND";

interface AttendanceLogEntry {
  type: ActionType;
  memberId: string;
  memberName: string;
  timestamp: Timestamp;
  userAgent?: string;
  deviceId?: string;
  deviceModel?: string;
  clientIp?: string;
  actorMemberId?: string;
  actorName?: string;
  isProxyAction?: boolean;
}

interface Team {
  id: string;
  name: string;
  members: Member[];
}

function getOrCreateDeviceId(): string {
  try {
    if (typeof localStorage === "undefined") return "dev_node";
    const key = "fb_device_id";
    let id = localStorage.getItem(key);
    if (!id) {
      id = "dev_" + (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2) + Date.now().toString(36));
      localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return "dev_fallback";
  }
}

function getAssociatedMemberId(groupId: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(`fb_actor_${groupId}`) || null;
  } catch {
    return null;
  }
}

function maskIp(ip?: string): string {
  if (!ip) return "";
  const trimmed = ip.trim();
  if (trimmed.includes(".")) {
    const parts = trimmed.split(".");
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.*.*`;
    }
  }
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":");
    if (parts.length >= 2) {
      return `${parts[0]}:${parts[1]}:****`;
    }
  }
  return "***";
}

interface LastAttendanceRecord {
  memberId: string;
  memberName: string;
  lastAction: "attending" | "not_attending";
  lastTimestamp: number;
  lastMatchId: string;
}

function getLastAttendanceKey(groupId: string): string {
  return `fb_last_attendance_${groupId}`;
}

function getLastAttendance(groupId: string): LastAttendanceRecord | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(getLastAttendanceKey(groupId));
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LastAttendanceRecord>;
      if (parsed && typeof parsed.memberId === "string" && parsed.memberId) {
        return {
          memberId: parsed.memberId,
          memberName: parsed.memberName || "",
          lastAction: parsed.lastAction === "not_attending" ? "not_attending" : "attending",
          lastTimestamp: typeof parsed.lastTimestamp === "number" ? parsed.lastTimestamp : 0,
          lastMatchId: parsed.lastMatchId || "",
        };
      }
    }
    // Fallback to existing actor key so returning users get their card right away.
    const actorId = localStorage.getItem(`fb_actor_${groupId}`);
    if (actorId) {
      return {
        memberId: actorId,
        memberName: "",
        lastAction: "attending",
        lastTimestamp: 0,
        lastMatchId: "",
      };
    }
    return null;
  } catch {
    return null;
  }
}

function saveLastAttendance(groupId: string, record: LastAttendanceRecord) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(getLastAttendanceKey(groupId), JSON.stringify(record));
  } catch {}
}

function setAssociatedMemberId(groupId: string, memberId: string) {
  try {
    if (typeof localStorage === "undefined") return;
    const key = `fb_actor_${groupId}`;
    if (!localStorage.getItem(key)) {
      localStorage.setItem(key, memberId);
    }
  } catch {}
}

const Attendance = () => {
  const { groupId, group } = useGroup();
  const { memberId: linkedMemberId } = useGroupLinkedMember(groupId);
  const groupPath = useGroupPath();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { t, lang, intlLocale } = useLanguage();

  const [members, setMembers] = useState<Member[]>([]);
  const [pendingMatches, setPendingMatches] = useState<Match[]>([]);
  const selectedMatchRef = useRef<string | null>(null);
  const fetchVersion = useRef(0);
  const [match, setMatch] = useState<Match | null>(null);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [attendance, setAttendance] = useState<Map<string, AttendanceRecord>>(
    new Map()
  );
  const [notAttendance, setNotAttendance] = useState<
    Map<string, AttendanceRecord>
  >(new Map());
  const [isSubmitting, setIsSubmitting] = useState<Set<string>>(new Set());
  const [attendanceHistory, setAttendanceHistory] = useState<
    AttendanceLogEntry[]
  >([]);
  const [lastAttendance, setLastAttendance] =
    useState<LastAttendanceRecord | null>(() => getLastAttendance(groupId));
  const [effectEvent, setEffectEvent] = useState<AttendanceEffectEvent | null>(
    null
  );
  const [pulsingCard, setPulsingCard] = useState<{
    id: string;
    kind: "happy" | "sad";
  } | null>(null);
  const [attendingBump, setAttendingBump] = useState(0);
  const [absentBump, setAbsentBump] = useState(0);
  const effectSeqRef = useRef(0);
  const pulseTimerRef = useRef<number | null>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [mapExpanded, setMapExpanded] = useState(false);

  useEffect(() => {
    setLastAttendance(getLastAttendance(groupId));
    setEffectEvent(null);
    setPulsingCard(null);
  }, [groupId]);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission>(
    typeof Notification !== "undefined" ? Notification.permission : "denied"
  );
  const [isRegisteringNotif, setIsRegisteringNotif] = useState(false);
  const [teamPool, setTeamPool] = useState<Member[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [teamSearch, setTeamSearch] = useState("");
  const [teamBuilderInitialized, setTeamBuilderInitialized] = useState(false);

  const membersMap = useMemo(
    () => new Map(members.map((m) => [m.id, m])),
    [members]
  );

  // Tick every minute so the countdown + closed status stay live without a refresh.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);

  const { closingTime, isAttendanceClosed, isReminderOnly, timeUntilClose } = useMemo(() => {
    if (!match) {
      return {
        closingTime: null,
        isAttendanceClosed: false,
        isReminderOnly: false,
        timeUntilClose: null,
      };
    }

    const isReminderOnly = Boolean(match.attendanceReminderOnly);
    const closeHours = match.attendanceCloseHours ?? 12;
    const matchDate = new Date(match.date.seconds * 1000);

    const closingDate = new Date(
      matchDate.getTime() - closeHours * 60 * 60 * 1000
    );

    const isClosed = !isReminderOnly && now > closingDate;
    let timeUntilClose: {
      label: string;
      tone: "safe" | "warning" | "danger";
    } | null = null;

    if (now <= closingDate) {
      const diffMs = closingDate.getTime() - now.getTime();
      const diffHours = diffMs / (1000 * 60 * 60);
      const totalHours = Math.floor(diffHours);
      const days = Math.floor(totalHours / 24);
      const hours = totalHours % 24;
      const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));

      let label = "";
      if (days >= 1) {
        label = hours > 0 ? t("attendance.daysHoursLeft", { days, hours }) : t("attendance.daysLeft", { days });
      } else if (totalHours >= 1) {
        label = `${totalHours}h ${minutes}'`;
      } else {
        label = `${minutes}'`;
      }

      let tone: "safe" | "warning" | "danger" = "safe";
      if (diffHours < 12) tone = "danger";
      else if (diffHours < 24) tone = "warning";

      timeUntilClose = { label, tone };
    }

    return {
      closingTime: closingDate,
      isAttendanceClosed: isClosed,
      isReminderOnly,
      timeUntilClose,
    };
  }, [match, now]);

  useEffect(() => {
    if (!matchId) {
      setAttendanceHistory([]); // Clear history if no match
      return;
    }

    const logQuery = query(
      collection(db, "matches", matchId, "attendanceLog"),
      orderBy("timestamp", "desc"),
      limit(50)
    );

    const version = fetchVersion.current;
    const unsubscribe = onSnapshot(logQuery, (snapshot) => {
      if (version !== fetchVersion.current) return;
      const history = snapshot.docs.map(
        (doc) => doc.data() as AttendanceLogEntry
      );
      setAttendanceHistory(history);
    });

    // Cleanup listener on component unmount or when matchId changes
    return () => unsubscribe();
  }, [matchId]);

  const fetchMatchAndMembers = useCallback(async (requestedMatchId?: string) => {
    const version = ++fetchVersion.current;
    if (requestedMatchId) selectedMatchRef.current = requestedMatchId;

    const membersCacheKey = `bun_pay_members_cache_v1:${groupId}`;
    const attendanceCacheKey = `bun_pay_attendance_cache_v1:${groupId}`;

    let cachedMatchId: string | null = requestedMatchId || selectedMatchRef.current || null;
    let hydratedFromCache = false;

    if (!requestedMatchId) {
      try {
        const cachedMembersRaw = localStorage.getItem(membersCacheKey);
        if (cachedMembersRaw) {
          const cachedMembers = JSON.parse(cachedMembersRaw) as Member[];
          if (Array.isArray(cachedMembers) && cachedMembers.length > 0) {
            setMembers(cachedMembers.filter((member) => !member.inactive && !member.isOpponent));
          }
        }
        const cachedRaw = localStorage.getItem(attendanceCacheKey);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw) as {
            pendingMatches?: Match[];
            selectedMatchId?: string | null;
            attendance?: [string, AttendanceRecord][];
            notAttendance?: [string, AttendanceRecord][];
          };
          if (Array.isArray(parsed.pendingMatches) && parsed.selectedMatchId) {
            const cachedMatch = parsed.pendingMatches.find((item) => item.id === parsed.selectedMatchId);
            if (cachedMatch) {
              setPendingMatches(parsed.pendingMatches);
              setMatch(cachedMatch);
              setMatchId(cachedMatch.id);
              selectedMatchRef.current = cachedMatch.id;
              cachedMatchId = cachedMatch.id;
              if (Array.isArray(parsed.attendance)) setAttendance(new Map(parsed.attendance));
              if (Array.isArray(parsed.notAttendance)) setNotAttendance(new Map(parsed.notAttendance));
              setIsLoading(false);
              hydratedFromCache = true;
            }
          }
        }
      } catch {}
    }

    if (!hydratedFromCache) {
      setIsLoading(true);
      setMatchId(null);
      setAttendance(new Map());
      setNotAttendance(new Map());
      setAttendanceHistory([]);
    }
    setTeams([]);
    setTeamPool([]);
    setTeamBuilderInitialized(false);
    setTeamSearch("");
    setMapExpanded(false);
    try {
      const matchesQuery = query(
        collection(db, "matches"),
        where("groupId", "==", groupId),
        where("status", "==", "PENDING"),
        orderBy("createdAt", "desc")
      );
      const membersQuery = query(
        collection(db, "members"),
        where("groupId", "==", groupId),
        orderBy("name", "asc")
      );

      // Fire matches + members AND speculative attendance fetch in ONE parallel round-trip
      // when a matchId is already known (cached or explicitly requested).
      const [matchSnapshot, membersSnapshot, prefetchedAtt, prefetchedNotAtt] = await Promise.all([
        getDocs(matchesQuery),
        getDocs(membersQuery),
        cachedMatchId ? getDocs(collection(db, "matches", cachedMatchId, "attendance")) : Promise.resolve(null),
        cachedMatchId ? getDocs(collection(db, "matches", cachedMatchId, "not_attending")) : Promise.resolve(null),
      ]);
      if (version !== fetchVersion.current) return;

      const allMembersList = membersSnapshot.docs.map((snapshot) => {
        const data = snapshot.data();
        return {
          ...data,
          id: snapshot.id,
          avatarUrl: data.avatarUrl || data.accountAvatarUrl || undefined,
        } as Member;
      });
      try {
        localStorage.setItem(membersCacheKey, JSON.stringify(allMembersList));
      } catch {}
      setMembers(allMembersList.filter((member) => !member.inactive && !member.isOpponent));

      const availableMatches = matchSnapshot.docs
        .filter((snapshot) => !snapshot.data().isDeleted)
        .map((snapshot) => ({ ...snapshot.data(), id: snapshot.id } as Match));
      setPendingMatches(availableMatches);
      const selectedMatch = availableMatches.find((item) => item.id === selectedMatchRef.current)
        || availableMatches[0];
      if (!selectedMatch) {
        setMatch(null);
        setMatchId(null);
        selectedMatchRef.current = null;
        try { localStorage.removeItem(attendanceCacheKey); } catch {}
        return;
      }

      const [attendanceSnapshot, notAttendanceSnapshot] =
        cachedMatchId === selectedMatch.id && prefetchedAtt && prefetchedNotAtt
          ? [prefetchedAtt, prefetchedNotAtt]
          : await Promise.all([
              getDocs(collection(db, "matches", selectedMatch.id, "attendance")),
              getDocs(collection(db, "matches", selectedMatch.id, "not_attending")),
            ]);
      if (version !== fetchVersion.current) return;

      const attendanceEntries: [string, AttendanceRecord][] = attendanceSnapshot.docs.map(
        (snapshot) => [snapshot.id, snapshot.data() as AttendanceRecord]
      );
      const notAttendanceEntries: [string, AttendanceRecord][] = notAttendanceSnapshot.docs.map(
        (snapshot) => [snapshot.id, snapshot.data() as AttendanceRecord]
      );

      setAttendance(new Map(attendanceEntries));
      setNotAttendance(new Map(notAttendanceEntries));
      selectedMatchRef.current = selectedMatch.id;
      setMatch(selectedMatch);
      setMatchId(selectedMatch.id);

      try {
        localStorage.setItem(
          attendanceCacheKey,
          JSON.stringify({
            pendingMatches: availableMatches,
            selectedMatchId: selectedMatch.id,
            attendance: attendanceEntries,
            notAttendance: notAttendanceEntries,
          })
        );
      } catch {}
    } catch (error) {
      if (version !== fetchVersion.current) return;
      if (!hydratedFromCache) {
        setMatch(null);
        toast({
          variant: "destructive",
          title: t("common.error"),
          description: t("attendance.loadError"),
        });
      }
      console.error("Error fetching data: ", error);
    } finally {
      if (version === fetchVersion.current) setIsLoading(false);
    }
  }, [toast, groupId]);

  useEffect(() => {
    const requests = fetchVersion;
    void fetchMatchAndMembers();
    return () => { requests.current++; };
  }, [fetchMatchAndMembers]);

  const removeDiacritics = (str: string) => {
    return str
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D");
  };

  const attendanceMembers = useMemo(() => {
    return Array.from(attendance.entries()).map(([memberId, record]) => {
      const knownMember = membersMap.get(memberId);
      return (
        knownMember || {
          id: memberId,
          name: record?.memberName || t("attendance.anonymous"),
        }
      );
    });
  }, [attendance, membersMap]);

  const filteredMembers = useMemo(() => {
    const lowerCaseSearch = removeDiacritics(search.toLowerCase());
    const filtered = members.filter(
      (m) =>
        removeDiacritics(m.name.toLowerCase()).includes(lowerCaseSearch) ||
        (m.nickname &&
          removeDiacritics(m.nickname.toLowerCase()).includes(lowerCaseSearch))
    );

    // Sort: priority first, then keep alphabetical ordering.
    return filtered.sort((a, b) => {
      const isAPriority = !!a.isPriority;
      const isBPriority = !!b.isPriority;
      if (isAPriority && !isBPriority) return -1;
      if (!isAPriority && isBPriority) return 1;

      return 0;
    });
  }, [members, search]);

  const heroMember = useMemo(() => {
    if (!lastAttendance?.memberId) return null;
    return membersMap.get(lastAttendance.memberId) || null;
  }, [lastAttendance, membersMap]);

  const showHeroSlot = Boolean(heroMember && !search.trim());

  const gridMembers = useMemo(() => {
    if (!showHeroSlot || !heroMember) return filteredMembers;
    return filteredMembers.filter((m) => m.id !== heroMember.id);
  }, [filteredMembers, showHeroSlot, heroMember]);

  const pickRandom = (items: string[]) =>
    items[Math.floor(Math.random() * items.length)];

  const triggerCardPulse = (id: string, kind: "happy" | "sad") => {
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    setPulsingCard({ id, kind });
    pulseTimerRef.current = window.setTimeout(() => {
      setPulsingCard((prev) => (prev?.id === id ? null : prev));
    }, 900);
  };

  const handleRegisterNotification = async () => {
    setIsRegisteringNotif(true);
    try {
      const token = await ensureNotificationToken(null, groupId);
      if (token) {
        setNotifPermission("granted");
        toast({
          title: t("attendance.notifEnabledTitle"),
          description: t("attendance.notifEnabledDesc"),
        });
      } else {
        setNotifPermission(
          typeof Notification !== "undefined" ? Notification.permission : "denied"
        );
        toast({
          variant: "destructive",
          title: t("attendance.notifBlockedTitle"),
          description: t("attendance.notifBlockedDesc"),
        });
      }
    } catch {
      toast({
        variant: "destructive",
        title: t("common.error"),
        description: t("attendance.notifErrorDesc"),
      });
    } finally {
      setIsRegisteringNotif(false);
    }
  };

  const handleUpdateStatus = async (
    memberId: string,
    memberName: string,
    status: "attending" | "not_attending"
  ) => {
    if (!matchId || isLoading) return;

    // Idempotent guard: if already in the requested state, skip.
    const wasAttending = attendance.has(memberId);
    const wasNotAttending = notAttendance.has(memberId);
    if (status === "attending" && wasAttending) return;
    if (status === "not_attending" && wasNotAttending) return;

    const isHeroNow = showHeroSlot && heroMember?.id === memberId;
    const cardEl = cardRefs.current.get(memberId);
    const rect = cardEl?.getBoundingClientRect();
    const originX = rect
      ? rect.left + rect.width / 2
      : typeof window !== "undefined"
      ? window.innerWidth / 2
      : 0;
    const originY = rect
      ? rect.top + rect.height / 2
      : typeof window !== "undefined"
      ? window.innerHeight / 2
      : 0;
    const avatarUrl = membersMap.get(memberId)?.avatarUrl;

    setIsSubmitting((prev) => new Set(prev).add(memberId));
    try {
      const deviceId = getOrCreateDeviceId();
      const screen = typeof window !== "undefined" && window.screen ? `${window.screen.width}x${window.screen.height}@${window.devicePixelRatio || 1}` : "";
      const platform = typeof navigator !== "undefined" ? (navigator.platform || "") : "";
      const actorMemberId = linkedMemberId || getAssociatedMemberId(groupId);
      if (!linkedMemberId) setAssociatedMemberId(groupId, memberId);

      await postApiJson(`/public/${groupId}/attendance`, {
        matchId,
        memberId,
        action: status,
        deviceId,
        screen,
        platform,
        actorMemberId,
      });

      const lastRecord: LastAttendanceRecord = {
        memberId,
        memberName,
        lastAction: status,
        lastTimestamp: Date.now(),
        lastMatchId: matchId,
      };
      saveLastAttendance(groupId, lastRecord);
      setLastAttendance(lastRecord);

      let transition: AttendanceTransition;
      let stampLabel = "";

      // Optimistic UI update + playful feedback
      if (status === "attending") {
        setAttendance((prev) => {
          const newMap = new Map(prev);
          newMap.set(memberId, {
            timestamp: Timestamp.now(),
            memberName,
            userAgent: navigator.userAgent,
          });
          return newMap;
        });
        setNotAttendance((prev) => {
          const newMap = new Map(prev);
          newMap.delete(memberId);
          return newMap;
        });
        setAttendingBump((v) => v + 1);
        if (wasNotAttending) setAbsentBump((v) => v + 1);

        if (wasNotAttending) {
          transition = "comeback";
          stampLabel = t("attendance.stampComeback");
        } else if (isHeroNow) {
          transition = "attend_hero";
          stampLabel = t("attendance.stampRecorded");
        } else {
          transition = "attend_new";
          stampLabel = t("attendance.stampRecorded");
        }

        if (!prefersReducedMotion() && typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(transition === "comeback" ? [25, 40, 35] : [25]);
        }

        triggerCardPulse(memberId, "happy");
        const toastMsg =
          transition === "comeback"
            ? pickRandom([
                t("attendance.toastComeback1", { name: memberName }),
                t("attendance.toastComeback2", { name: memberName }),
              ])
            : transition === "attend_hero"
            ? t("attendance.toastHeroAttend", { name: memberName })
            : pickRandom([
                t("attendance.toastAttend1", { name: memberName }),
                t("attendance.toastAttend2", { name: memberName }),
                t("attendance.toastAttend3", { name: memberName }),
              ]);
        toast({
          title: t("attendance.attendSuccessTitle"),
          description: toastMsg,
        });
      } else {
        setNotAttendance((prev) => {
          const newMap = new Map(prev);
          newMap.set(memberId, {
            timestamp: Timestamp.now(),
            memberName,
            userAgent: navigator.userAgent,
          });
          return newMap;
        });
        setAttendance((prev) => {
          const newMap = new Map(prev);
          newMap.delete(memberId);
          return newMap;
        });
        setAbsentBump((v) => v + 1);
        if (wasAttending) setAttendingBump((v) => v + 1);

        if (wasAttending) {
          transition = "cancel_attend";
          stampLabel = t("attendance.stampBroken");
        } else {
          transition = "mark_absent";
          stampLabel = "";
        }

        if (!prefersReducedMotion() && typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(wasAttending ? [45, 30, 20] : [18]);
        }

        triggerCardPulse(memberId, "sad");
        const toastMsg = wasAttending
          ? pickRandom([
              t("attendance.toastCancel1", { name: memberName }),
              t("attendance.toastCancel2", { name: memberName }),
            ])
          : pickRandom([
              t("attendance.toastAbsent1", { name: memberName }),
              t("attendance.toastAbsent2", { name: memberName }),
            ]);
        toast({
          title: t("attendance.absentSuccessTitle"),
          description: toastMsg,
        });
      }

      effectSeqRef.current += 1;
      setEffectEvent({
        id: effectSeqRef.current,
        transition,
        memberId,
        memberName,
        avatarUrl,
        originX,
        originY,
        stampLabel,
      });
    } catch (error) {
      console.error("Error updating status:", error);
      toast({
        variant: "destructive",
        title: t("common.error"),
        description: t("attendance.updateErrorDesc"),
      });
    } finally {
      setIsSubmitting((prev) => {
        const newSubmitting = new Set(prev);
        newSubmitting.delete(memberId);
        return newSubmitting;
      });
    }
  };

  const initializeTeamsFromMatch = useCallback(() => {
    if (!match) return;

    const baseTeamCount = match.teamCount || match.teamsConfig?.length || 2;
    const fallbackIds = ["A", "B", "C"];
    const teamIds = fallbackIds.slice(0, baseTeamCount);

    const configTeams = match.teamsConfig || [];
    const builtTeams = teamIds.map((teamId, index) => {
      const configTeam =
        configTeams.find((team) => team.id === teamId) || configTeams[index];
      const memberIds =
        configTeam?.members?.map((m) => m.id) || configTeam?.memberIds || [];
      const memberList = memberIds
        .map((memberId) => {
          const memberFromList = membersMap.get(memberId);
          if (memberFromList) return memberFromList;
          const attendanceRecord = attendance.get(memberId);
          if (attendanceRecord) {
            return { id: memberId, name: attendanceRecord.memberName };
          }
          return null;
        })
        .filter((m): m is Member => Boolean(m))
        .filter((m) => attendance.has(m.id));

      return {
        id: configTeam?.id || teamId,
        name: configTeam?.name || t("attendance.teamDefaultName", { id: teamId }),
        members: memberList,
      };
    });

    const assignedIds = new Set(
      builtTeams.flatMap((team) => team.members.map((member) => member.id))
    );
    const poolMembers = attendanceMembers.filter(
      (member) => !assignedIds.has(member.id)
    );

    setTeams(builtTeams);
    setTeamPool(poolMembers);
    setTeamBuilderInitialized(true);
  }, [attendance, attendanceMembers, match, membersMap]);

  useEffect(() => {
    if (!hasFeature(groupId, group, "teamPropose") || !match || teamBuilderInitialized || isLoading) return;
    initializeTeamsFromMatch();
  }, [initializeTeamsFromMatch, isLoading, match, teamBuilderInitialized, groupId, group]);

  useEffect(() => {
    if (!teamBuilderInitialized) return;

    const assignedIds = new Set(
      teams.flatMap((team) => team.members.map((member) => member.id))
    );

    setTeamPool((prevPool) => {
      const existingPool = prevPool.filter((member) =>
        attendance.has(member.id)
      );
      const poolIds = new Set(existingPool.map((member) => member.id));
      const newAttendees = attendanceMembers.filter(
        (member) => !assignedIds.has(member.id) && !poolIds.has(member.id)
      );
      if (
        newAttendees.length === 0 &&
        existingPool.length === prevPool.length
      ) {
        return prevPool;
      }
      return [...existingPool, ...newAttendees];
    });
  }, [attendance, attendanceMembers, teamBuilderInitialized, teams]);

  const handleTeamDragStart = (
    e: DragEvent,
    member: Member,
    source: string
  ) => {
    e.dataTransfer.setData("member", JSON.stringify(member));
    e.dataTransfer.setData("source", source);
  };

  const handleTeamDrop = (e: DragEvent, targetTeamId: string | "pool") => {
    e.preventDefault();
    const memberData = e.dataTransfer.getData("member");
    if (!memberData) return;

    const member: Member = JSON.parse(memberData);
    const source = e.dataTransfer.getData("source");

    setTeams((prevTeams) => {
      let updatedTeams = prevTeams.map((team) =>
        team.id === source
          ? {
              ...team,
              members: team.members.filter((m) => m.id !== member.id),
            }
          : team
      );

      if (targetTeamId !== "pool") {
        updatedTeams = updatedTeams.map((team) =>
          team.id === targetTeamId
            ? team.members.some((m) => m.id === member.id)
              ? team
              : { ...team, members: [...team.members, member] }
            : team
        );
      }

      return updatedTeams;
    });

    setTeamPool((prevPool) => {
      const filteredPool = prevPool.filter((m) => m.id !== member.id);
      if (targetTeamId === "pool" && attendance.has(member.id)) {
        return filteredPool.some((m) => m.id === member.id)
          ? filteredPool
          : [...filteredPool, member];
      }
      return filteredPool;
    });
  };

  const handleResetTeams = () => {
    setTeams((prevTeams) =>
      prevTeams.map((team) => ({ ...team, members: [] }))
    );
    setTeamPool(attendanceMembers);
  };

  const handleAutoBalanceElo = () => {
    if (teams.length === 0) {
      toast({
        variant: "destructive",
        title: t("attendance.noTeamsTitle"),
        description: t("attendance.noTeamsDesc"),
      });
      return;
    }

    // Collect all attending members currently in either pool or teams
    const allPlayersMap = new Map<string, Member>();
    teamPool.forEach((m) => allPlayersMap.set(m.id, m));
    teams.forEach((t) => t.members.forEach((m) => allPlayersMap.set(m.id, m)));
    attendanceMembers.forEach((m) => allPlayersMap.set(m.id, m));

    const playersToBalance = Array.from(allPlayersMap.values());
    if (playersToBalance.length === 0) {
      toast({
        variant: "destructive",
        title: t("attendance.noAttendeesTitle"),
        description: t("attendance.noAttendeesDesc"),
      });
      return;
    }

    const { teams: balancedTeamLists, deltaElo } = balanceTeamsByElo(
      playersToBalance,
      teams.length
    );

    const updatedTeams = teams.map((team, idx) => ({
      ...team,
      members: balancedTeamLists[idx] || [],
    }));

    setTeams(updatedTeams);
    setTeamPool([]);

    toast({
      title: t("attendance.balancedTitle"),
      description: t("attendance.balancedDesc", {
        players: playersToBalance.length,
        teams: teams.length,
        delta: deltaElo,
      }),
    });
  };

  const [isSendingTeams, setIsSendingTeams] = useState(false);
  const [isPasscodeDialogOpen, setIsPasscodeDialogOpen] = useState(false);
  const [passcode, setPasscode] = useState("");
  const [showPasscode, setShowPasscode] = useState(false);

  // Validate teams before opening passcode dialog.
  const handleSendTeamsClick = () => {
    if (!matchId) return;
    const teamsWithMembers = teams.filter((t) => t.members.length > 0);
    if (teamsWithMembers.length === 0) {
      toast({
        variant: "destructive",
        title: t("attendance.noTeamSelectedTitle"),
        description: t("attendance.noTeamSelectedDesc"),
      });
      return;
    }
    if (teamPool.length > 0) {
      const proceed = window.confirm(
        t("attendance.confirmUnassigned", { count: teamPool.length })
      );
      if (!proceed) return;
    }
    setPasscode("");
    setShowPasscode(false);
    setIsPasscodeDialogOpen(true);
  };

  const handleSendTeamsToSlack = async () => {
    if (!matchId || !passcode.trim()) return;
    const teamsWithMembers = teams.filter((t) => t.members.length > 0);

    setIsSendingTeams(true);
    try {
      await postApiJson("/teams/propose", {
        matchId,
        passcode: passcode.trim(),
        teamsConfig: teamsWithMembers.map((t) => ({
          id: t.id,
          name: t.name,
          members: t.members.map((m) => ({
            id: m.id,
            name: m.name,
            ...(typeof m.elo === "number" ? { elo: m.elo } : {}),
          })),
        })),
      });
      setIsPasscodeDialogOpen(false);
      setPasscode("");
      toast({
        title: t("attendance.proposeSuccessTitle"),
        description: t("attendance.proposeSuccessDesc"),
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: t("common.error"),
        description:
          err instanceof Error
            ? err.message
            : t("attendance.proposeErrorDesc"),
      });
    } finally {
      setIsSendingTeams(false);
    }
  };

  const filteredTeamPool = useMemo(() => {
    const lowerCaseSearch = removeDiacritics(teamSearch.toLowerCase());
    return teamPool.filter(
      (member) =>
        removeDiacritics(member.name.toLowerCase()).includes(lowerCaseSearch) ||
        (member.nickname &&
          removeDiacritics(member.nickname.toLowerCase()).includes(
            lowerCaseSearch
          ))
    );
  }, [teamPool, teamSearch]);

  if (isLoading) {
    return (
      <div className="flex justify-center items-center min-h-screen bg-gradient-to-br from-background via-secondary/20 to-background">
        <Loader2 className="h-12 w-12 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!match) {
    return (
      <PublicPageShell
        backTo={groupPath("public")}
        currentSubPath="public/attendance"
        maxWidth="5xl"
        centered
      >
        <div className="text-center max-w-md mx-auto">
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground mb-3">
            {t("attendance.noPendingTitle")}
          </h1>
          <p className="text-muted-foreground mb-6">
            {t("attendance.noPendingDesc")}
          </p>
          <Button onClick={() => navigate(groupPath("public"))}>
            <ArrowLeft className="h-4 w-4 mr-2" />
            {t("common.back")}
          </Button>
        </div>
      </PublicPageShell>
    );
  }

  return (
    <PublicPageShell
      backTo={groupPath("public")}
      currentSubPath="public/attendance"
      maxWidth="5xl"
    >
      <div>
        {pendingMatches.length > 1 && (
          <div className="mb-6 space-y-2">
            <label htmlFor="attendance-match" className="text-sm font-medium">{t("attendance.chooseMatch")}</label>
            <select
              id="attendance-match"
              value={matchId || ""}
              disabled={isLoading || isSubmitting.size > 0 || isSendingTeams || isPasscodeDialogOpen}
              onChange={(event) => void fetchMatchAndMembers(event.target.value)}
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-50"
            >
              {pendingMatches.map((item) => (
                <option key={item.id} value={item.id}>
                  {formatMatchDateTime(item.date, lang)}{item.venueName ? ` · ${item.venueName}` : ""}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="mb-8">
          {(() => {
            const matchDate = new Date(match.date.seconds * 1000);
            const weekdayLabel = matchDate
              .toLocaleDateString(intlLocale, { weekday: "long", timeZone: MATCH_TZ })
              .replace(/^./, (c) => c.toUpperCase());
            const dayMonthYear = matchDate.toLocaleDateString(intlLocale, {
              day: "2-digit",
              month: "2-digit",
              year: "numeric",
              timeZone: MATCH_TZ,
            });
            const { hour: matchHour, minute: matchMinute } =
              getMatchTimeParts(matchDate);
            const hasTime = !(matchHour === 0 && matchMinute === 0);
            const timeLabel = hasTime
              ? matchDate.toLocaleTimeString(intlLocale, {
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZone: MATCH_TZ,
                })
              : null;

            const countdownTone = timeUntilClose?.tone ?? "safe";
            const countdownToneClass = {
              safe: "bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-500/10 dark:border-emerald-500/30 dark:text-emerald-300",
              warning: "bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-500/10 dark:border-amber-500/30 dark:text-amber-300",
              danger: "bg-red-50 border-red-200 text-red-700 dark:bg-red-500/10 dark:border-red-500/30 dark:text-red-300",
            }[countdownTone];

            return (
              <Card
                className={`overflow-hidden shadow-card border-l-4 ${
                  isAttendanceClosed
                    ? "border-l-red-500"
                    : "border-l-emerald-500"
                }`}
              >
                <CardContent className="p-0">
                  {/* Vùng 1: Status pill + title nhỏ */}
                  <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-3">
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <span className="text-base leading-none">{getGroupEmoji(group)}</span>
                      <span className="text-xs font-semibold uppercase tracking-wider">
                        {group?.sport === "badminton"
                          ? t("attendance.headerVenueBadminton")
                          : t("attendance.headerVenueDefault")}
                      </span>
                    </div>
                    {isAttendanceClosed ? (
                      <Badge
                        variant="destructive"
                        className="gap-1 px-2.5 py-1"
                      >
                        <span className="h-1.5 w-1.5 rounded-full bg-white" />
                        {t("attendance.statusClosed")}
                      </Badge>
                    ) : (
                      <Badge className="gap-1 px-2.5 py-1 bg-emerald-500 hover:bg-emerald-600 text-white">
                        <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
                        {t("attendance.statusOpen")}
                      </Badge>
                    )}
                  </div>

                  {/* Vùng 2: Date hero */}
                  <div className="px-5 pb-4 text-center">
                    <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary/80">
                      {weekdayLabel}
                    </p>
                    <p className="mt-1 text-4xl font-black tracking-tight text-foreground tabular-nums sm:text-5xl">
                      {dayMonthYear}
                    </p>
                    {timeLabel && (
                      <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-sm font-bold text-primary">
                        <CalendarIcon className="h-3.5 w-3.5" />
                        {timeLabel}
                      </div>
                    )}
                  </div>

                  {/* Vùng venue */}
                  {(match.venueName || match.mapIframe) && (
                    <div className="border-t border-border/60 bg-muted/30 px-5 py-3">
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <MapPin className="h-4 w-4 text-primary" />
                        {match.venueName && (
                          <span className="font-semibold text-foreground">
                            {match.venueName}
                          </span>
                        )}
                        {match.mapIframe && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            onClick={() => setMapExpanded((v) => !v)}
                          >
                            {mapExpanded ? (
                              <ChevronUp className="h-3 w-3 mr-1" />
                            ) : (
                              <ChevronDown className="h-3 w-3 mr-1" />
                            )}
                            {mapExpanded ? t("attendance.hideMap") : t("attendance.showMap")}
                          </Button>
                        )}
                      </div>
                      {mapExpanded && match.mapIframe && (
                        <div
                          className="mx-auto mt-3 w-full max-w-lg rounded-lg overflow-hidden border shadow-sm [&_iframe]:w-full [&_iframe]:h-64"
                          dangerouslySetInnerHTML={{
                            __html: match.mapIframe.trim().startsWith("<iframe")
                              ? match.mapIframe
                              : "",
                          }}
                        />
                      )}
                    </div>
                  )}

                  {/* Vùng 3: Stats grid */}
                  <div className="grid grid-cols-3 divide-x border-t border-border/60">
                    <div className="flex flex-col items-center justify-center px-3 py-4">
                      <span
                        key={`att-${attendingBump}`}
                        className={cn(
                          "text-3xl font-black tabular-nums text-emerald-600 inline-block",
                          attendingBump > 0 && "att-stat-bump"
                        )}
                      >
                        {attendance.size}
                      </span>
                      <span className="mt-0.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        {t("attendance.statAttending")}
                      </span>
                    </div>
                    <div className="flex flex-col items-center justify-center px-3 py-4">
                      <span
                        key={`abs-${absentBump}`}
                        className={cn(
                          "text-3xl font-black tabular-nums inline-block",
                          notAttendance.size > 0
                            ? "text-red-500"
                            : "text-muted-foreground/40",
                          absentBump > 0 && "att-stat-bump"
                        )}
                      >
                        {notAttendance.size}
                      </span>
                      <span className="mt-0.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                        {t("attendance.statAbsent")}
                      </span>
                    </div>
                    <div className="flex flex-col items-center justify-center px-3 py-4">
                      {isAttendanceClosed ? (
                        <>
                          <span className="text-xl font-black text-red-500">
                            ✕
                          </span>
                          <span className="mt-0.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                            {t("attendance.statClosed")}
                          </span>
                        </>
                      ) : (
                        <>
                          <span
                            className={`text-2xl font-black tabular-nums ${
                              countdownTone === "danger"
                                ? "text-red-600"
                                : countdownTone === "warning"
                                ? "text-amber-600"
                                : "text-emerald-600"
                            }`}
                          >
                            {timeUntilClose?.label ?? (isReminderOnly ? t("attendance.statOpen") : "--")}
                          </span>
                          <span className="mt-0.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                            {isReminderOnly
                              ? timeUntilClose
                                ? t("attendance.statReminder")
                                : t("attendance.statAttendance")
                              : t("attendance.statRemaining")}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Shimmering squad turnout bar */}
                  {(attendance.size > 0 || notAttendance.size > 0) && (
                    <div className="border-t border-border/60 px-5 py-2.5 bg-muted/20">
                      <div className="h-2 w-full rounded-full bg-muted overflow-hidden">
                        <div
                          className="shimmer-bar h-full rounded-full bg-gradient-to-r from-emerald-500 via-teal-400 to-emerald-500 transition-all duration-700 ease-out"
                          style={{
                            width: `${Math.min(
                              100,
                              Math.round(
                                (attendance.size /
                                  Math.max(1, attendance.size + notAttendance.size)) *
                                  100
                              )
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Closing time hint / closed warning */}
                  {isAttendanceClosed ? (
                    <div className={`border-t px-5 py-3 text-center text-sm ${countdownToneClass}`}>
                      <p className="font-semibold">
                        {t("attendance.closedNoticeTitle")}
                      </p>
                      <p className="mt-0.5 text-xs opacity-90">
                        {t("attendance.closedNoticeDesc")}
                      </p>
                    </div>
                  ) : (
                    closingTime && (
                      <div className={`border-t px-5 py-2 text-center text-xs ${countdownToneClass}`}>
                        {isReminderOnly ? (
                          now > closingTime ? (
                            <span>
                              {t("attendance.reminderPassedPrefix")}
                              <span className="font-bold tabular-nums">
                                {closingTime.toLocaleString(intlLocale, {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                  day: "2-digit",
                                  month: "2-digit",
                                  timeZone: MATCH_TZ,
                                })}
                              </span>
                              {t("attendance.reminderPassedSuffix")}
                            </span>
                          ) : (
                            <span>
                              {t("attendance.reminderAtPrefix")}{" "}
                              <span className="font-bold tabular-nums">
                                {closingTime.toLocaleString(intlLocale, {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                  day: "2-digit",
                                  month: "2-digit",
                                  timeZone: MATCH_TZ,
                                })}
                              </span>{" "}
                              {t("attendance.reminderAtSuffix")}
                            </span>
                          )
                        ) : (
                          <span>
                            {t("attendance.closesAtPrefix")}{" "}
                            <span className="font-bold tabular-nums">
                              {closingTime.toLocaleString(intlLocale, {
                                hour: "2-digit",
                                minute: "2-digit",
                                day: "2-digit",
                                month: "2-digit",
                                timeZone: MATCH_TZ,
                              })}
                            </span>
                          </span>
                        )}
                      </div>
                    )
                  )}
                </CardContent>
              </Card>
            );
          })()}

          {/* Action buttons row */}
          <div className="mt-3 flex flex-wrap gap-2 justify-center">
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm">
                  <History className="h-4 w-4 mr-2" />
                  {t("attendance.historyBtn")}
                </Button>
              </DialogTrigger>
              <DialogContent className="max-w-md sm:max-w-2xl">
                <DialogHeader>
                  <DialogTitle>
                    {t("attendance.historyTitle", { count: attendanceHistory.length })}
                  </DialogTitle>
                </DialogHeader>
                <div className="max-h-[60vh] overflow-y-auto">
                  {attendanceHistory.length === 0 ? (
                    <p className="text-sm text-muted-foreground text-center py-6">
                      {t("attendance.noHistory")}
                    </p>
                  ) : (
                    <Table>
                      <TableHeader className="sticky top-0 bg-background/95 backdrop-blur-sm">
                        <TableRow>
                          <TableHead className="w-[110px]">{t("attendance.colAction")}</TableHead>
                          <TableHead>{t("attendance.colMember")}</TableHead>
                          <TableHead>{t("attendance.colDevice")}</TableHead>
                          <TableHead className="w-[120px]">{t("attendance.colTime")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {attendanceHistory.map((entry, index) => {
                          const actionMeta: Record<
                            ActionType,
                            { label: string; className: string }
                          > = {
                            ATTEND: {
                              label: t("attendance.actAttend"),
                              className:
                                "bg-emerald-100 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:text-emerald-300 dark:hover:bg-emerald-500/20",
                            },
                            NOT_ATTEND: {
                              label: t("attendance.actNotAttend"),
                              className:
                                "bg-red-100 text-red-700 hover:bg-red-100 dark:bg-red-500/15 dark:text-red-300 dark:hover:bg-red-500/20",
                            },
                            CANCEL_ATTEND: {
                              label: t("attendance.actCancelAttend"),
                              className:
                                "bg-amber-100 text-amber-800 hover:bg-amber-100 dark:bg-amber-500/15 dark:text-amber-300 dark:hover:bg-amber-500/20",
                            },
                            CANCEL_NOT_ATTEND: {
                              label: t("attendance.actCancelNotAttend"),
                              className:
                                "bg-slate-100 text-slate-700 hover:bg-slate-100 dark:bg-slate-500/20 dark:text-slate-300 dark:hover:bg-slate-500/25",
                            },
                          };
                          const meta = actionMeta[entry.type] || {
                            label: entry.type,
                            className: "bg-slate-100 text-slate-700 dark:bg-slate-500/20 dark:text-slate-300",
                          };

                          const sameDeviceCount = entry.deviceId
                            ? attendanceHistory.filter((h) => h.deviceId === entry.deviceId).length
                            : 0;

                          return (
                            <TableRow key={index}>
                              <TableCell>
                                <Badge
                                  variant="secondary"
                                  className={meta.className}
                                >
                                  {meta.label}
                                </Badge>
                              </TableCell>
                              <TableCell className="font-medium">
                                <div>{entry.memberName}</div>
                                {entry.isProxyAction && entry.actorName && (
                                  <div className="text-[11px] text-amber-600 dark:text-amber-400 font-normal mt-0.5">
                                    {t("attendance.proxyBy")} <b>{entry.actorName}</b>
                                  </div>
                                )}
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground">
                                <div className="font-medium text-foreground">
                                  {entry.deviceModel || (entry.userAgent ? t("attendance.mobileDevice") : "—")}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                                  {entry.clientIp && (
                                    <span>IP: {maskIp(entry.clientIp)}</span>
                                  )}
                                  {sameDeviceCount > 1 && (
                                    <Badge variant="outline" className="text-[10px] px-1 py-0 border-amber-500/50 text-amber-600 dark:text-amber-400">
                                      {t("attendance.sameDeviceCount", { count: sameDeviceCount })}
                                    </Badge>
                                  )}
                                </div>
                              </TableCell>
                              <TableCell className="text-xs text-muted-foreground">
                                {entry.timestamp?.seconds
                                  ? new Date(
                                      entry.timestamp.seconds * 1000
                                    ).toLocaleString(intlLocale, {
                                      hour: "2-digit",
                                      minute: "2-digit",
                                      day: "2-digit",
                                      month: "2-digit",
                                      timeZone: MATCH_TZ,
                                    })
                                  : "--"}
                              </TableCell>
                            </TableRow>
                          );
                        })}
                      </TableBody>
                    </Table>
                  )}
                </div>
              </DialogContent>
            </Dialog>
            {notifPermission === "default" && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleRegisterNotification}
                disabled={isRegisteringNotif}
              >
                {isRegisteringNotif ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Bell className="h-4 w-4 mr-2" />
                )}
                {t("attendance.enableNotifBtn")}
              </Button>
            )}
          </div>
        </div>

        <Card className="mb-6 shadow-card sticky top-4 z-10 bg-background/80 backdrop-blur-sm">
          <CardContent className="pt-6">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={t("attendance.searchPlaceholder")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-10"
              />
            </div>
          </CardContent>
        </Card>

        <div className="mb-4 p-3 bg-muted/50 rounded-lg border border-dashed">
          <p className="text-sm text-muted-foreground flex items-center gap-2">
            <Repeat className="h-4 w-4" />
            <span>
              {t("attendance.autoAttendHintPrefix")}{" "}
              <span className="font-medium text-foreground">{t("attendance.autoAttendHintHighlight")}</span>{" "}
              {t("attendance.autoAttendHintSuffix")}
            </span>
          </p>
        </div>

        {(() => {
          const renderMemberCard = (member: Member, isHero = false) => {
            const isAttending = attendance.has(member.id);
            const isNotAttending = notAttendance.has(member.id);
            const isProcessing = isSubmitting.has(member.id);
            const statusKey: "attending" | "not_attending" | "neutral" =
              isAttending
                ? "attending"
                : isNotAttending
                ? "not_attending"
                : "neutral";
            const animalBadge =
              statusKey === "attending"
                ? getMemberAnimal(member.id, "happy")
                : statusKey === "not_attending"
                ? getMemberAnimal(member.id, "sleepy")
                : null;
            const pulseState =
              pulsingCard?.id === member.id ? pulsingCard.kind : null;
            const lastTimeLabel =
              isHero && lastAttendance?.lastTimestamp
                ? new Date(lastAttendance.lastTimestamp).toLocaleString(
                    intlLocale,
                    {
                      hour: "2-digit",
                      minute: "2-digit",
                      day: "2-digit",
                      month: "2-digit",
                      timeZone: MATCH_TZ,
                    }
                  )
                : null;

            return (
              <Card
                key={member.id}
                ref={(el) => {
                  if (el) {
                    cardRefs.current.set(member.id, el);
                  } else {
                    cardRefs.current.delete(member.id);
                  }
                }}
                className={cn(
                  "shadow-card transition-all duration-300 relative overflow-hidden",
                  isHero &&
                    "border-2 ring-2 ring-primary/25 shadow-lg att-hero-enter",
                  statusKey === "attending" &&
                    "bg-gradient-to-br from-emerald-50/90 via-background to-pink-50/70 dark:from-emerald-950/35 dark:via-background dark:to-pink-950/25 border-emerald-400/80 shadow-[0_6px_24px_-6px_rgba(16,185,129,0.28)]",
                  statusKey === "not_attending" &&
                    "bg-gradient-to-br from-slate-200/75 via-slate-100/70 to-slate-200/60 dark:from-slate-900/80 dark:via-slate-900/60 dark:to-slate-800/70 border-slate-300 dark:border-slate-700",
                  statusKey === "neutral" &&
                    "bg-card border-dashed border-rose-300/75 dark:border-rose-400/35",
                  pulseState === "happy" && "att-card-glow-pop",
                  pulseState === "sad" && "att-sink-sad"
                )}
              >
                {/* Heart watermark reflecting current state */}
                <div className="pointer-events-none absolute -bottom-4 -right-3 z-0">
                  <HeartWatermark status={statusKey} />
                </div>

                {/* Top-right controls: auto-attendance + heart state indicator */}
                <div className="absolute top-2 right-2 z-10 flex items-center gap-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7 bg-background/60 backdrop-blur-[2px] hover:bg-background/90"
                        onClick={async (e) => {
                          e.stopPropagation();
                          await postApiJson(`/public/${groupId}/auto-attendance`, {
                            memberId: member.id,
                            enabled: !member.autoAttendance,
                          });
                          fetchMatchAndMembers();
                        }}
                      >
                        <Repeat
                          className={`h-4 w-4 ${
                            member.autoAttendance
                              ? "text-blue-500"
                              : "text-muted-foreground"
                          }`}
                        />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      <p>
                        {member.autoAttendance
                          ? t("attendance.disableAutoAttend")
                          : t("attendance.enableAutoAttend")}
                      </p>
                    </TooltipContent>
                  </Tooltip>

                  <span
                    className={cn(
                      "inline-flex items-center justify-center h-7 w-7 rounded-full",
                      statusKey === "attending" &&
                        "bg-rose-500/12 text-rose-500 drop-shadow-[0_0_8px_rgba(244,63,94,0.45)]",
                      statusKey === "not_attending" &&
                        "bg-slate-400/20 text-slate-500 dark:text-slate-400",
                      statusKey === "neutral" &&
                        "bg-rose-500/5 text-rose-400/75"
                    )}
                    aria-hidden="true"
                  >
                    {statusKey === "attending" ? (
                      <GlowingHeartIcon className="w-4 h-4 att-heartbeat" />
                    ) : statusKey === "not_attending" ? (
                      <BrokenHeartIcon className="w-4 h-4" />
                    ) : (
                      <CrackedHeartIcon className="w-4 h-4" />
                    )}
                  </span>
                </div>

                <CardContent
                  className={cn(
                    "relative z-10 p-4 flex flex-col items-center text-center h-full w-full min-w-0",
                    isHero && "sm:flex-row sm:items-center sm:text-left sm:gap-5 sm:p-5"
                  )}
                >
                  {/* Hero top label */}
                  {isHero && (
                    <div className="w-full sm:hidden mb-2 flex items-center justify-center gap-1.5 pr-12">
                      <Badge className="bg-primary/15 text-primary border border-primary/30 hover:bg-primary/15 text-[11px] font-semibold">
                        {t("attendance.lastAttendanceBadge")}
                        {lastTimeLabel ? ` · ${lastTimeLabel}` : ""}
                      </Badge>
                    </div>
                  )}

                  {/* Avatar with state ring & animal badge */}
                  <div
                    className={cn(
                      "relative shrink-0",
                      isHero ? "pt-1 sm:pt-0 mb-2 sm:mb-0" : "pt-4 mb-2.5"
                    )}
                  >
                    <MemberAvatar
                      name={member.name}
                      avatarUrl={member.avatarUrl}
                      size="xl"
                      className={cn(
                        "transition-all duration-300 shadow-sm",
                        isHero ? "h-20 w-20 sm:h-24 sm:w-24" : "h-16 w-16 sm:h-20 sm:w-20",
                        statusKey === "attending" &&
                          "ring-[3px] ring-emerald-400 shadow-[0_0_16px_rgba(16,185,129,0.35)]",
                        statusKey === "not_attending" &&
                          "ring-2 ring-slate-400/70 grayscale-[80%] opacity-75",
                        statusKey === "neutral" &&
                          "ring-2 ring-background opacity-95"
                      )}
                    />
                    {statusKey === "attending" && (
                      <span
                        className="absolute -bottom-0.5 -left-1 inline-flex items-center justify-center h-6 w-6 rounded-full bg-emerald-500 text-white shadow ring-2 ring-background"
                        aria-hidden="true"
                      >
                        <Check className="h-3.5 w-3.5 stroke-[3]" />
                      </span>
                    )}
                    {animalBadge && (
                      <span
                        className={cn(
                          "absolute -bottom-1 -right-1 text-lg leading-none drop-shadow-sm select-none",
                          statusKey === "not_attending" && "grayscale-[30%]"
                        )}
                        aria-hidden="true"
                      >
                        {animalBadge}
                      </span>
                    )}
                  </div>

                  {/* Member identity & ELO */}
                  <div
                    className={cn(
                      "flex-grow w-full min-w-0 flex flex-col",
                      isHero ? "items-center sm:items-start" : "items-center"
                    )}
                  >
                    {isHero && (
                      <div className="hidden sm:flex items-center gap-2 mb-1.5 pr-16">
                        <Badge className="bg-primary/15 text-primary border border-primary/30 hover:bg-primary/15 text-[11px] font-semibold">
                          {t("attendance.lastAttendanceBadge")}
                          {lastTimeLabel ? ` · ${lastTimeLabel}` : ""}
                        </Badge>
                      </div>
                    )}

                    <p
                      className={cn(
                        "font-bold leading-tight truncate w-full px-1",
                        isHero ? "text-xl sm:text-2xl sm:px-0" : "text-lg px-1",
                        statusKey === "not_attending"
                          ? "text-slate-600 dark:text-slate-300"
                          : "text-foreground"
                      )}
                      title={member.name}
                    >
                      {member.name}
                    </p>

                    <div
                      className={cn(
                        "mt-1 min-h-[1.6rem] w-full min-w-0 flex flex-wrap items-center gap-1.5",
                        isHero
                          ? "justify-center sm:justify-start"
                          : "justify-center px-1"
                      )}
                    >
                      {member.nickname && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <span
                              tabIndex={0}
                              className="inline-flex max-w-full cursor-help"
                            >
                              <Badge
                                variant="secondary"
                                className="max-w-full text-xs px-2.5 py-0.5 inline-flex items-center overflow-hidden"
                                title={member.nickname}
                              >
                                <span className="truncate block max-w-full">
                                  {member.nickname}
                                </span>
                              </Badge>
                            </span>
                          </TooltipTrigger>
                          <TooltipContent side="top">
                            <p>{member.nickname}</p>
                          </TooltipContent>
                        </Tooltip>
                      )}
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border",
                          statusKey === "attending" &&
                            "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
                          statusKey === "not_attending" &&
                            "bg-slate-400/15 text-slate-600 dark:text-slate-300 border-slate-400/30",
                          statusKey === "neutral" &&
                            "bg-rose-500/8 text-rose-500/90 dark:text-rose-300 border-rose-300/50 dark:border-rose-400/25"
                        )}
                      >
                        {statusKey === "attending"
                          ? t("attendance.statusAttendingBadge")
                          : statusKey === "not_attending"
                          ? t("attendance.statusAbsentBadge")
                          : t("attendance.waitingHeart")}
                      </span>
                    </div>

                    {/* ELO Rating & Tier Badge (football ELO groups only) */}
                    {hasFeature(groupId, group, "elo") && (
                      <div
                        className={cn(
                          "mt-1.5 mb-2 flex flex-col gap-1.5",
                          isHero ? "items-center sm:items-start" : "items-center"
                        )}
                      >
                        <div
                          className={cn(
                            "flex items-center gap-1.5 flex-wrap",
                            isHero ? "justify-center sm:justify-start" : "justify-center"
                          )}
                        >
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-black bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/30 tabular-nums">
                            {member.eloRank ? `#${member.eloRank} · ` : ""}⚡{" "}
                            {member.elo ?? 1000}
                          </span>
                          {(() => {
                            const tierKey =
                              member.eloTier || getEloTier(member.elo ?? 1000);
                            const tier = TIER_CONFIG[tierKey] || TIER_CONFIG.silver;
                            return (
                              <Badge
                                variant="outline"
                                className={cn(
                                  "text-[10px] px-1.5 py-0 h-4 font-normal",
                                  tier.bgBadge
                                )}
                              >
                                {tier.icon} {t(`elo.tiers.${tierKey}` as any)}
                              </Badge>
                            );
                          })()}
                        </div>

                        {typeof member.matchesPlayed === "number" &&
                          member.matchesPlayed > 0 && (
                            <div
                              className={cn(
                                "flex flex-col gap-1 text-[11px] text-muted-foreground tabular-nums",
                                isHero ? "items-center sm:items-start" : "items-center"
                              )}
                            >
                              <span>
                                {t("attendance.matchesCount", {
                                  count: member.matchesPlayed,
                                })}{" "}
                                · {member.wins ?? 0}W-{member.draws ?? 0}D-
                                {member.losses ?? 0}L ·{" "}
                                <strong className="text-foreground font-semibold">
                                  {t("attendance.winRatePct", {
                                    rate: Math.round(member.winRate ?? 0),
                                  })}
                                </strong>
                              </span>
                              {Array.isArray(member.recentForm) &&
                                member.recentForm.length > 0 && (
                                  <div className="flex items-center gap-1">
                                    {member.recentForm.slice(0, 5).map((r, i) => (
                                      <span
                                        key={i}
                                        className={cn(
                                          "inline-flex items-center justify-center w-4 h-4 rounded text-[9px] font-bold leading-none",
                                          r === "W"
                                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                                            : r === "D"
                                            ? "bg-slate-500/15 text-slate-600 dark:text-slate-300 border border-slate-400/30"
                                            : "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30"
                                        )}
                                      >
                                        {r}
                                      </span>
                                    ))}
                                  </div>
                                )}
                            </div>
                          )}
                      </div>
                    )}
                  </div>

                  {/* Action buttons */}
                  <div
                    className={cn(
                      "flex gap-2 mt-auto shrink-0",
                      isHero ? "w-full sm:w-52 sm:mt-0" : "w-full mt-2"
                    )}
                  >
                    <Button
                      variant={isAttending ? "secondary" : "default"}
                      onClick={() =>
                        handleUpdateStatus(member.id, member.name, "attending")
                      }
                      disabled={
                        isProcessing ||
                        (isAttending && !isAttendanceClosed) ||
                        isAttendanceClosed
                      }
                      className={cn(
                        "flex-1",
                        isAttending &&
                          "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-400/40"
                      )}
                    >
                      {isProcessing && !isNotAttending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : isAttending ? (
                        <>
                          <Check className="h-4 w-4 mr-1" />
                          {t("attendance.btnYes")}
                        </>
                      ) : (
                        t("attendance.btnAttend")
                      )}
                    </Button>
                    <Button
                      variant={isNotAttending ? "destructive" : "outline"}
                      onClick={() =>
                        handleUpdateStatus(
                          member.id,
                          member.name,
                          "not_attending"
                        )
                      }
                      disabled={
                        isProcessing ||
                        (isNotAttending && !isAttendanceClosed) ||
                        isAttendanceClosed
                      }
                      className="flex-1"
                    >
                      {isProcessing && !isAttending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : isNotAttending ? (
                        <>
                          <X className="h-4 w-4 mr-1" />
                          {t("attendance.btnAbsent")}
                        </>
                      ) : (
                        t("attendance.btnNo")
                      )}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          };

          return (
            <>
              {showHeroSlot && heroMember ? (
                <div className="mb-6">
                  {renderMemberCard(heroMember, true)}
                  <p className="mt-2 text-center text-xs text-muted-foreground">
                    {t("attendance.notYouHint")}
                  </p>
                </div>
              ) : (
                !search.trim() &&
                filteredMembers.length > 0 && (
                  <p className="mb-3 text-center text-xs text-muted-foreground">
                    {t("attendance.firstTimeHint")}
                  </p>
                )
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                {gridMembers.map((member) => renderMemberCard(member, false))}
              </div>
            </>
          );
        })()}
        {filteredMembers.length === 0 && !isLoading && (
          <div className="text-center py-12 text-muted-foreground col-span-full">
            <Users className="h-12 w-12 mx-auto mb-3 opacity-50" />
            <p>{t("attendance.noMembersFound")}</p>
          </div>
        )}

        {hasFeature(groupId, group, "teamPropose") && (<Card className="mt-10 shadow-card">
          <CardHeader>
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div className="space-y-1.5">
                <CardTitle className="flex items-center gap-2">
                  <Users className="h-5 w-5" />
                  {t("attendance.teamBuilderTitle")}
                </CardTitle>
                <CardDescription>
                  {t("attendance.teamBuilderDesc")}
                </CardDescription>
              </div>
              <Button
                onClick={handleSendTeamsClick}
                disabled={isSendingTeams}
                className="shrink-0"
              >
                {isSendingTeams ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <Bell className="h-4 w-4 mr-2" />
                )}
                {t("attendance.sendToSlackBtn")}
              </Button>

              {/* Passcode dialog */}
              <Dialog open={isPasscodeDialogOpen} onOpenChange={setIsPasscodeDialogOpen}>
                <DialogContent className="max-w-sm">
                  <DialogHeader>
                    <DialogTitle>{t("attendance.passcodeTitle")}</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-4 py-2">
                    <p className="text-sm text-muted-foreground">
                      {t("attendance.passcodeDesc")}
                    </p>
                    <div className="relative">
                      <Input
                        type={showPasscode ? "text" : "password"}
                        placeholder="Passcode..."
                        value={passcode}
                        onChange={(e) => setPasscode(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && handleSendTeamsToSlack()}
                        className="pr-10 font-mono"
                        autoFocus
                      />
                      <Button
                        variant="ghost"
                        size="icon"
                        type="button"
                        className="absolute right-1 top-1/2 -translate-y-1/2 h-7 w-7"
                        onClick={() => setShowPasscode((v) => !v)}
                      >
                        {showPasscode ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </Button>
                    </div>
                    <div className="flex gap-2 justify-end">
                      <Button
                        variant="outline"
                        onClick={() => setIsPasscodeDialogOpen(false)}
                        disabled={isSendingTeams}
                      >
                        {t("common.cancel")}
                      </Button>
                      <Button
                        onClick={handleSendTeamsToSlack}
                        disabled={isSendingTeams || !passcode.trim()}
                      >
                        {isSendingTeams ? (
                          <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        ) : (
                          <Bell className="h-4 w-4 mr-2" />
                        )}
                        {t("attendance.sendBtn")}
                      </Button>
                    </div>
                  </div>
                </DialogContent>
              </Dialog>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="relative w-full sm:max-w-xs">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={t("attendance.searchPoolPlaceholder")}
                  value={teamSearch}
                  onChange={(e) => setTeamSearch(e.target.value)}
                  className="pl-10"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 justify-between sm:justify-end">
                <Badge variant="outline" className="py-2">
                  {t("attendance.waitingCount", { count: teamPool.length })}
                </Badge>
                <Button
                  variant="outline"
                  onClick={handleAutoBalanceElo}
                  className="bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 border-amber-500/30 font-semibold"
                >
                  <Sparkles className="h-4 w-4 mr-1.5 text-amber-500" />
                  {t("attendance.autoBalanceBtn")}
                </Button>
                <Button
                  variant="ghost"
                  onClick={handleResetTeams}
                  className="inline-flex"
                >
                  <RotateCcw className="h-4 w-4 mr-2" />
                  {t("attendance.resetPoolBtn")}
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <Card
                className="shadow-card border-dashed"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => handleTeamDrop(e, "pool")}
              >
                <CardHeader>
                  <CardTitle className="text-lg">
                    {t("attendance.poolTitle", { count: filteredTeamPool.length })}
                  </CardTitle>
                  <CardDescription>
                    {t("attendance.poolDesc")}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2 min-h-[220px] max-h-[420px] overflow-y-auto">
                  {filteredTeamPool.length === 0 ? (
                    <div className="text-sm text-muted-foreground">
                      {t("attendance.poolEmpty")}
                    </div>
                  ) : (
                    filteredTeamPool.map((member) => (
                      <div
                        key={member.id}
                        draggable
                        onDragStart={(e) =>
                          handleTeamDragStart(e, member, "pool")
                        }
                        className="p-3 rounded-lg border bg-card cursor-move hover:shadow-md transition-all"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <MemberAvatar
                              name={member.name}
                              avatarUrl={member.avatarUrl}
                              size="md"
                              className="h-9 w-9"
                            />
                            <div className="min-w-0">
                              <p className="font-semibold leading-tight break-words">
                                {member.name}
                              </p>
                            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                              {member.nickname && (
                                <Badge
                                  variant="secondary"
                                  className="text-[10px] px-1.5 py-0 max-w-full truncate inline-block"
                                  title={member.nickname}
                                >
                                  {member.nickname}
                                </Badge>
                              )}
                              <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
                                ⚡ {member.elo ?? 1000}
                              </span>
                            </div>
                          </div>
                          </div>
                          <Badge variant="outline" className="text-[10px] shrink-0">
                            {t("attendance.dragLabel")}
                          </Badge>
                        </div>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>

              {teams.length === 0 ? (
                <Card className="shadow-card lg:col-span-2 xl:col-span-3">
                  <CardContent className="p-6 text-muted-foreground">
                    {t("attendance.noTeamConfig")}
                  </CardContent>
                </Card>
              ) : (
                teams.map((team) => (
                  <Card
                    key={team.id}
                    className="shadow-card"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => handleTeamDrop(e, team.id)}
                  >
                    <CardHeader>
                      <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base sm:text-lg">
                        <span>{team.name}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="secondary">{t("attendance.peopleCount", { count: team.members.length })}</Badge>
                          {team.members.length > 0 && (
                            <>
                              <Badge
                                variant="outline"
                                className="text-xs font-bold text-amber-700 dark:text-amber-300 bg-amber-500/10 border-amber-500/30 tabular-nums"
                              >
                                {t("attendance.avgElo", { elo: Math.round(team.members.reduce((sum, m) => sum + (m.elo ?? 1000), 0) / team.members.length) })}
                              </Badge>
                              {team.members.some((m) => (m.matchesPlayed ?? 0) > 0) && (
                                <Badge
                                  variant="outline"
                                  className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border-emerald-500/30 tabular-nums"
                                >
                                  {t("attendance.winRatePct", {
                                    rate: Math.round(
                                      team.members.reduce((sum, m) => sum + (m.winRate ?? 0), 0) /
                                        team.members.length
                                    ),
                                  })}
                                </Badge>
                              )}
                            </>
                          )}
                        </div>
                      </CardTitle>
                      <CardDescription>
                        {t("attendance.dropHereDesc")}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2 min-h-[220px]">
                      {team.members.length === 0 ? (
                        <div className="text-sm text-muted-foreground">
                          {t("attendance.teamEmpty")}
                        </div>
                      ) : (
                        team.members.map((member) => (
                          <div
                            key={member.id}
                            draggable
                            onDragStart={(e) =>
                              handleTeamDragStart(e, member, team.id)
                            }
                            className="p-3 rounded-lg border bg-card cursor-move hover:shadow-md transition-all"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <MemberAvatar
                                  name={member.name}
                                  avatarUrl={member.avatarUrl}
                                  size="md"
                                  className="h-9 w-9"
                                />
                                <div className="min-w-0">
                                  <p className="font-medium leading-tight break-words">
                                    {member.name}
                                  </p>
                                <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                  {member.nickname && (
                                    <Badge
                                      variant="secondary"
                                      className="text-[10px] px-1.5 py-0 max-w-full truncate inline-block"
                                      title={member.nickname}
                                    >
                                      {member.nickname}
                                    </Badge>
                                  )}
                                  <span className="text-[10px] font-black px-1.5 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
                                    ⚡ {member.elo ?? 1000}
                                  </span>
                                </div>
                              </div>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </CardContent>
                  </Card>
                ))
              )}
            </div>
          </CardContent>
        </Card>)}
      </div>
      <AttendanceBurst event={effectEvent} />
      <AttendanceOverlay
        event={effectEvent}
        onDismiss={() => setEffectEvent(null)}
      />
    </PublicPageShell>
  );
};

export default Attendance;
