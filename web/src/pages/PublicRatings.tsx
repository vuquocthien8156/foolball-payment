import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { PublicPageShell } from "@/components/PublicPageShell";
import { FloatingReactions } from "@/components/FloatingReactions";
import { MemberAvatar } from "@/components/MemberAvatar";
import { groupIdOf } from "@/lib/groups";
import { useState, useEffect, useMemo, useCallback } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Loader2,
  Trophy,
  TrendingUp,
  Calendar,
  Info,
  ChevronDown,
} from "lucide-react";
import {
  collection,
  query,
  orderBy,
  onSnapshot,
  getDocs,
  doc,
  getDoc,
  where,
  Timestamp,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { cn, MATCH_TZ, formatMatchDateTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { AggregatedStat, aggregateLiveStats } from "@/lib/liveStats";
import { useActionConfigs } from "@/hooks/useActionConfigs";
import { useLanguage } from "@/contexts/LanguageContext";

interface Match {
  id: string;
  date: Timestamp | string;
  totalAmount: number;
  status: "PENDING" | "COMPLETED" | "PUBLISHED";
  isDeleted?: boolean;
  ratingsPublished?: boolean;
  teamNames?: Record<string, string>;
  teamsConfig?: { id: string; name: string; members?: { id: string }[] }[];
}

interface Member {
  id: string;
  name: string;
}

interface RatingData {
  averageScore: number;
  totalPoints: number;
  ratingCount: number;
  details: { ratedBy: string; score: number }[];
}

interface MvpData {
  mvpId: string;
  mvpName: string;
  voteCount: number;
  votedBy: string[];
}

interface LiveEvent {
  id: string;
  memberId?: string;
  type:
    | "goal"
    | "assist"
    | "yellow"
    | "red"
    | "foul"
    | "save_gk"
    | "tackle"
    | "dribble"
    | "note"
    | string;
  note?: string;
  minute?: number | null;
  second?: number | null;
}

interface AdminRating {
  score: number;
  notes?: string;
}

interface CombinedRatingData extends RatingData {
  adminScore: number;
  finalScore: number;
  hasAdminScore: boolean;
}

const MIN_MVP_VOTES = 2;

const EVENT_KEYS = new Set([
  "goal",
  "assist",
  "save_gk",
  "tackle",
  "dribble",
  "foul",
  "yellow",
  "red",
  "note",
]);

const topByField = (
  stats: (AggregatedStat & { name: string })[],
  field: keyof AggregatedStat
) => {
  return stats
    .filter((s) => (s[field] as number) > 0)
    .sort((a, b) => (b[field] as number) - (a[field] as number));
};

const PublicRatings = () => {
  const { groupId, group } = useGroup();
  const groupPath = useGroupPath();
  const { t, lang, intlLocale } = useLanguage();
  const { labelMap, weights, loading: actionsLoading } = useActionConfigs();
  const labelFor = useCallback(
    (key: string) =>
      EVENT_KEYS.has(key)
        ? t(`ratings.events.${key}` as any)
        : labelMap.get(key) || key,
    [labelMap, t]
  );
  const positiveExtras = useMemo(
    () =>
      new Set(
        (weights.extras || [])
          .filter((ex) => !ex.isNegative)
          .map((ex) => ex.key)
      ),
    [weights.extras]
  );
  const negativeExtras = useMemo(
    () =>
      new Set(
        (weights.extras || [])
          .filter((ex) => ex.isNegative)
          .map((ex) => ex.key)
      ),
    [weights.extras]
  );
  const badgeClassFor = useCallback(
    (key: string) => {
      if (key === "goal") return "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300";
      if (key === "assist") return "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300";
      if (key === "save_gk") return "bg-cyan-100 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-300";
      if (key === "tackle") return "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300";
      if (key === "dribble") return "bg-purple-100 text-purple-700 dark:bg-purple-500/15 dark:text-purple-300";
      if (key === "note") return "bg-slate-100 text-slate-700 dark:bg-slate-500/20 dark:text-slate-300";
      if (key === "yellow") return "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300";
      if (key === "red") return "bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-300";
      if (key === "foul") return "bg-orange-100 text-orange-800 dark:bg-orange-500/15 dark:text-orange-300";
      if (positiveExtras.has(key)) return "bg-teal-100 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300";
      if (negativeExtras.has(key)) return "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300";
      return "bg-muted text-foreground";
    },
    [negativeExtras, positiveExtras]
  );
  const [matches, setMatches] = useState<Match[]>([]);
  const [members, setMembers] = useState<Map<string, string>>(new Map());
  const [memberAvatars, setMemberAvatars] = useState<Map<string, string>>(new Map());
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [playerRatings, setPlayerRatings] = useState<Map<string, RatingData>>(
    new Map()
  );
  const [adminRatings, setAdminRatings] = useState<Map<string, AdminRating>>(
    new Map()
  );
  const [mvpData, setMvpData] = useState<MvpData[]>([]);
  const [showAllMvp, setShowAllMvp] = useState(false);
  const [isLoadingDetails, setIsLoadingDetails] = useState(false);
  const [liveEvents, setLiveEvents] = useState<LiveEvent[]>([]);
  const [liveStatsList, setLiveStatsList] = useState<
    (AggregatedStat & { name: string })[]
  >([]);
  const [isLoadingLive, setIsLoadingLive] = useState(false);
  const [overallStats, setOverallStats] = useState<{
    topRatings: {
      memberId: string;
      memberName: string;
      finalScore: number;
      peerScore: number;
      adminScore: number;
    }[];
    topMvp: { memberId: string; memberName: string; voteCount: number }[];
    isLoading: boolean;
  }>({ topRatings: [], topMvp: [], isLoading: true });
  const [previousWeek, setPreviousWeek] = useState<{
    topRating: {
      memberId: string;
      memberName: string;
      finalScore: number;
      peerScore: number;
      adminScore: number;
    } | null;
    topMvp: { memberId: string; memberName: string; voteCount: number } | null;
    rangeLabel: string;
    isLoading: boolean;
  }>({
    topRating: null,
    topMvp: null,
    rangeLabel: "",
    isLoading: true,
  });
  const [latestMatchDateLabel, setLatestMatchDateLabel] = useState<string>("");
  const [openCollapsible, setOpenCollapsible] = useState<string | null>(null);
  const [isMatchFullyPaid, setIsMatchFullyPaid] = useState(false);
  const [expandedStats, setExpandedStats] = useState<Set<string>>(new Set());
  const combinedRatings = useMemo<Map<string, CombinedRatingData>>(() => {
    const merged = new Map<string, CombinedRatingData>();

    playerRatings.forEach((data, memberId) => {
      const adminScore = adminRatings.get(memberId)?.score ?? 0;
      const peerScore = Number.isFinite(data.averageScore)
        ? data.averageScore
        : 0;
      merged.set(memberId, {
        ...data,
        averageScore: peerScore,
        adminScore,
        hasAdminScore: adminRatings.has(memberId),
        finalScore: Math.min(peerScore + adminScore, 10),
      });
    });

    adminRatings.forEach((data, memberId) => {
      if (merged.has(memberId)) return;
      const adminScore = data.score ?? 0;
      merged.set(memberId, {
        averageScore: 0,
        totalPoints: 0,
        ratingCount: 0,
        details: [],
        adminScore,
        hasAdminScore: true,
        finalScore: Math.min(adminScore, 10),
      });
    });

    return merged;
  }, [adminRatings, playerRatings]);
  const topScoreEntries = useMemo(() => {
    if (combinedRatings.size === 0) return [];
    const entries = Array.from(combinedRatings.entries()).sort(
      ([, a], [, b]) => b.finalScore - a.finalScore
    );
    const topScore = entries[0][1].finalScore;
    return entries
      .filter(
        ([, rating]) => Math.abs(rating.finalScore - topScore) < 1e-9
      )
      .map(([memberId, rating]) => ({
        memberId,
        name: members.get(memberId) || t("common.unknown"),
        final: rating.finalScore,
        peer: rating.averageScore,
        admin: rating.adminScore,
        hasAdmin: rating.hasAdminScore,
        count: rating.ratingCount,
      }));
  }, [combinedRatings, members]);

  useEffect(() => {
    const fetchMembers = async () => {
      const membersSnapshot = await getDocs(query(collection(db, "members"), where("groupId", "==", groupId)));
      const membersMap = new Map(
        membersSnapshot.docs.map((doc) => [doc.id, doc.data().name as string])
      );
      const avatarsMap = new Map<string, string>();
      membersSnapshot.docs.forEach((doc) => {
        const data = doc.data();
        const avatarUrl = (data.avatarUrl || data.accountAvatarUrl) as string | undefined;
        if (avatarUrl) avatarsMap.set(doc.id, avatarUrl);
      });
      setMembers(membersMap);
      setMemberAvatars(avatarsMap);
    };
    fetchMembers();
  }, [groupId]);

  useEffect(() => {
    const matchesQuery = query(
      collection(db, "matches"),
      where("groupId", "==", groupId), where("status", "==", "PUBLISHED"),
      orderBy("date", "desc")
    );

    const unsubscribe = onSnapshot(matchesQuery, (querySnapshot) => {
      const list = querySnapshot.docs
        .map((doc) => ({ id: doc.id, ...doc.data() } as Match))
        .filter((m) => !m.isDeleted)
        .sort((a, b) => {
          const dateA =
            typeof a.date === "string" ? new Date(a.date) : a.date.toDate();
          const dateB =
            typeof b.date === "string" ? new Date(b.date) : b.date.toDate();
          return dateB.getTime() - dateA.getTime();
        });

      if (list.length > 0) {
        setMatches(list);
        const first = list[0];
        setSelectedMatchId((prev) => prev || first.id);
        const latestDate =
          typeof first.date === "string"
            ? new Date(first.date)
            : first.date.toDate();
        setLatestMatchDateLabel(formatMatchDateTime(latestDate, lang));
      } else {
        setMatches([]);
        setSelectedMatchId(null);
        setLatestMatchDateLabel("");
      }
      setIsLoading(false);
    });

    return () => unsubscribe();
  }, [groupId]);

  useEffect(() => {
    if (!selectedMatchId && matches.length > 0) {
      setSelectedMatchId(matches[0].id);
      const latestDate =
        typeof matches[0].date === "string"
          ? new Date(matches[0].date)
          : matches[0].date.toDate();
      setLatestMatchDateLabel(formatMatchDateTime(latestDate));
    }
  }, [matches, selectedMatchId]);

  useEffect(() => {
    if (!selectedMatchId) {
      setLiveEvents([]);
      setLiveStatsList([]);
      return;
    }
    setIsLoadingLive(true);
    const eventsQuery = query(
      collection(db, "matches", selectedMatchId, "liveEvents"),
      orderBy("createdAt", "desc")
    );
    const unsubscribe = onSnapshot(
      eventsQuery,
      (snapshot) => {
        const events = snapshot.docs.map(
          (d) => ({ id: d.id, ...d.data() } as LiveEvent)
        );
        setLiveEvents(events);
        setIsLoadingLive(false);
      },
      () => {
        setLiveEvents([]);
        setLiveStatsList([]);
        setIsLoadingLive(false);
      }
    );
    return () => unsubscribe();
  }, [selectedMatchId]);

  useEffect(() => {
    const statsMap = aggregateLiveStats(
      liveEvents.map((ev) => ({ memberId: ev.memberId, type: ev.type })),
      weights
    );
    const statsList = Array.from(statsMap.values())
      .map((stat) => ({
        ...stat,
        name: members.get(stat.memberId) || t("common.unknown"),
      }))
      .filter((s) => s.total > 0 || s.foul > 0 || s.yellow > 0 || s.red > 0)
      .sort((a, b) => {
        if (b.primaryScore !== a.primaryScore)
          return b.primaryScore - a.primaryScore;
        return b.total - a.total;
      });
    setLiveStatsList(statsList);
  }, [liveEvents, members, weights]);

  const selectedMatch = useMemo(
    () => matches.find((m) => m.id === selectedMatchId),
    [matches, selectedMatchId]
  );

  const memberTeamMap = useMemo(() => {
    const map = new Map<string, string>();
    const teams = selectedMatch?.teamsConfig || [];
    teams.forEach((team) =>
      (team.members || []).forEach((m) => map.set(m.id, team.id))
    );
    return map;
  }, [selectedMatch]);

  const displayTeams = useMemo(() => {
    if (selectedMatch?.teamsConfig?.length) {
      return selectedMatch.teamsConfig.map(
        (t) => [t.id, t.name] as [string, string]
      );
    }
    if (selectedMatch?.teamNames) {
      return Object.entries(selectedMatch.teamNames);
    }
    return [];
  }, [selectedMatch]);

  const teamScore = useMemo(() => {
    const map = new Map<string, number>();
    liveEvents.forEach((ev) => {
      if (ev.type !== "goal") return;
      const teamId = ev.memberId ? memberTeamMap.get(ev.memberId) : undefined;
      const key = teamId || "others";
      map.set(key, (map.get(key) || 0) + 1);
    });
    return map;
  }, [liveEvents, memberTeamMap]);

  const scoreLine = useMemo(() => {
    if (displayTeams.length >= 2) {
      const [homeId, homeName] = displayTeams[0];
      const [awayId, awayName] = displayTeams[1];
      return `${homeName} ${teamScore.get(homeId) || 0} - ${
        teamScore.get(awayId) || 0
      } ${awayName}`;
    }
    return null;
  }, [displayTeams, teamScore]);

  useEffect(() => {
    if (!selectedMatchId || members.size === 0) return;

    setIsLoadingDetails(true);
    setAdminRatings(new Map());

    let ratingsLoaded = false;
    let adminLoaded = false;
    const finishLoading = () => {
      if (ratingsLoaded && adminLoaded) {
        setIsLoadingDetails(false);
      }
    };

    // Check if ratings are published for this match
    const checkRatingsPublished = async () => {
      const matchRef = doc(db, "matches", selectedMatchId);
      const matchSnap = await getDoc(matchRef);
      if (matchSnap.exists() && groupIdOf(matchSnap.data()) === groupId) {
        setIsMatchFullyPaid(matchSnap.data().ratingsPublished || false);
      } else {
        setSelectedMatchId(null);
        setIsMatchFullyPaid(false);
      }
    };

    checkRatingsPublished();

    const ratingsQuery = query(
      collection(db, "matches", selectedMatchId, "ratings")
    );
    const unsubscribeRatings = onSnapshot(
      ratingsQuery,
      (ratingsSnapshot) => {
        const ratingsByPlayer = new Map<string, RatingData>();
        const mvpVotes = new Map<string, { count: number; voters: string[] }>();

        ratingsSnapshot.forEach((doc) => {
          const rating = doc.data();
          const ratedByName = members.get(rating.ratedByMemberId) || t("common.unknown");

          rating.playerRatings.forEach(
            (playerRating: { memberId: string; score: number }) => {
              const current = ratingsByPlayer.get(playerRating.memberId) || {
                averageScore: 0,
                totalPoints: 0,
                ratingCount: 0,
                details: [],
              };
              current.totalPoints += playerRating.score;
              current.ratingCount += 1;
              current.details.push({
                ratedBy: ratedByName,
                score: playerRating.score,
              });
              ratingsByPlayer.set(playerRating.memberId, current);
            }
          );

          if (rating.mvpPlayerId) {
            if (rating.ratedByMemberId === rating.mvpPlayerId) {
              // Bỏ qua tự vote MVP
              return;
            }
            const currentMvp = mvpVotes.get(rating.mvpPlayerId) || {
              count: 0,
              voters: [],
            };
            currentMvp.count += 1;
            currentMvp.voters.push(ratedByName);
            mvpVotes.set(rating.mvpPlayerId, currentMvp);
          }
        });

        ratingsByPlayer.forEach((data) => {
          data.averageScore = data.totalPoints / data.ratingCount;
        });

        const validMvpEntries = Array.from(mvpVotes.entries()).filter(
          ([, data]) => data.count >= MIN_MVP_VOTES
        );

        const sortedMvp = validMvpEntries
          .map(([mvpId, data]) => ({
            mvpId,
            mvpName: members.get(mvpId) || t("common.unknown"),
            voteCount: data.count,
            votedBy: data.voters,
          }))
          .sort((a, b) => b.voteCount - a.voteCount);

        setPlayerRatings(ratingsByPlayer);
        setMvpData(sortedMvp);
        ratingsLoaded = true;
        finishLoading();
      },
      (err) => {
        console.error("Error loading ratings", err);
        setPlayerRatings(new Map());
        setMvpData([]);
        ratingsLoaded = true;
        finishLoading();
      }
    );

    const adminRatingsQuery = query(
      collection(db, "matches", selectedMatchId, "adminRatings")
    );
    const unsubscribeAdminRatings = onSnapshot(
      adminRatingsQuery,
      (adminSnapshot) => {
        const adminMap = new Map<string, AdminRating>();
        adminSnapshot.forEach((docSnap) => {
          const data = docSnap.data() as AdminRating;
          adminMap.set(docSnap.id, {
            score: typeof data.score === "number" ? data.score : 0,
            notes: data.notes,
          });
        });
        setAdminRatings(adminMap);
        adminLoaded = true;
        finishLoading();
      },
      (err) => {
        console.error("Error loading admin ratings", err);
        setAdminRatings(new Map());
        adminLoaded = true;
        finishLoading();
      }
    );

    return () => {
      unsubscribeRatings();
      unsubscribeAdminRatings();
    };
  }, [selectedMatchId, members, groupId]);

  useEffect(() => {
    if (members.size === 0) return;

    const fetchOverallStats = async () => {
      setOverallStats((prev) => ({ ...prev, isLoading: true }));
      setPreviousWeek((prev) => ({ ...prev, isLoading: true }));

      const now = new Date();
      const day = now.getDay(); // 0 (Sun) - 6 (Sat)
      const daysSinceMonday = (day + 6) % 7;
      const startOfThisWeek = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - daysSinceMonday
      );
      startOfThisWeek.setHours(0, 0, 0, 0);
      const startOfPrevWeek = new Date(startOfThisWeek);
      startOfPrevWeek.setDate(startOfPrevWeek.getDate() - 7);
      const endOfPrevWeek = new Date(startOfThisWeek.getTime() - 1);
      const prevWeekLabel = `${startOfPrevWeek.toLocaleDateString(intlLocale, {
        timeZone: MATCH_TZ,
      })} - ${endOfPrevWeek.toLocaleDateString(intlLocale, { timeZone: MATCH_TZ })}`;

      const matchesQuery = query(
        collection(db, "matches"),
        where("groupId", "==", groupId), where("status", "==", "PUBLISHED")
      );
      const matchesSnapshot = await getDocs(matchesQuery);

      const allPlayerRatings = new Map<
        string,
        { finalTotal: number; peerTotal: number; adminTotal: number; matchCount: number }
      >();
      const allMvpVotes = new Map<string, number>();
      const weekPlayerRatings = new Map<
        string,
        { finalTotal: number; peerTotal: number; adminTotal: number; matchCount: number }
      >();
      const weekMvpVotes = new Map<string, number>();

      for (const matchDoc of matchesSnapshot.docs) {
        const matchData = matchDoc.data();
        if (matchData.isDeleted) continue;

        const sharesQuery = query(collection(matchDoc.ref, "shares"));
        const sharesSnapshot = await getDocs(sharesQuery);
        const totalShares = sharesSnapshot.size;
        if (totalShares === 0) continue;

        let paidCount = 0;
        sharesSnapshot.forEach((shareDoc) => {
          if (shareDoc.data().status === "PAID") {
            paidCount++;
          }
        });

        if (paidCount !== totalShares) {
          continue;
        }

        const dateObj = matchData.date as Timestamp | string | undefined;
        const matchDate = (dateObj as Timestamp)?.toDate
          ? (dateObj as Timestamp).toDate()
          : new Date(dateObj as string);
        const inPrevWeek =
          matchDate.getTime() >= startOfPrevWeek.getTime() &&
          matchDate.getTime() <= endOfPrevWeek.getTime();

        const perMatchPeer = new Map<string, { total: number; count: number }>();
        const perMatchAdmin = new Map<string, number>();

        const ratingsSnapshot = await getDocs(
          query(collection(matchDoc.ref, "ratings"))
        );
        const adminRatingsSnapshot = await getDocs(
          query(collection(matchDoc.ref, "adminRatings"))
        );

        ratingsSnapshot.forEach((ratingDoc) => {
          const rating = ratingDoc.data();

          rating.playerRatings.forEach(
            (playerRating: { memberId: string; score: number }) => {
              const current = perMatchPeer.get(playerRating.memberId) || {
                total: 0,
                count: 0,
              };
              perMatchPeer.set(playerRating.memberId, {
                total: current.total + playerRating.score,
                count: current.count + 1,
              });
            }
          );

          if (rating.mvpPlayerId) {
            if (rating.ratedByMemberId === rating.mvpPlayerId) {
              return;
            }
            allMvpVotes.set(
              rating.mvpPlayerId,
              (allMvpVotes.get(rating.mvpPlayerId) || 0) + 1
            );

            if (inPrevWeek) {
              weekMvpVotes.set(
                rating.mvpPlayerId,
                (weekMvpVotes.get(rating.mvpPlayerId) || 0) + 1
              );
            }
          }
        });

        adminRatingsSnapshot.forEach((adminDoc) => {
          const data = adminDoc.data();
          const rawScore = data.score;
          const adminScore =
            typeof rawScore === "number"
              ? rawScore
              : Number.parseFloat(rawScore || "0");
          if (!Number.isFinite(adminScore)) return;
          perMatchAdmin.set(adminDoc.id, adminScore);
        });

        const addMatchScores = (
          target: Map<
            string,
            { finalTotal: number; peerTotal: number; adminTotal: number; matchCount: number }
          >
        ) => {
          const ids = new Set([
            ...Array.from(perMatchPeer.keys()),
            ...Array.from(perMatchAdmin.keys()),
          ]);
          ids.forEach((memberId) => {
            const peerScore = perMatchPeer.has(memberId)
              ? Math.min(
                  5,
                  perMatchPeer.get(memberId)!.total /
                    Math.max(1, perMatchPeer.get(memberId)!.count)
                )
              : 0;
            const adminScore = Math.min(5, Math.max(0, perMatchAdmin.get(memberId) || 0));
            const finalScore = Math.min(peerScore + adminScore, 10);
            const current = target.get(memberId) || {
              finalTotal: 0,
              peerTotal: 0,
              adminTotal: 0,
              matchCount: 0,
            };
            target.set(memberId, {
              finalTotal: current.finalTotal + finalScore,
              peerTotal: current.peerTotal + peerScore,
              adminTotal: current.adminTotal + adminScore,
              matchCount: current.matchCount + 1,
            });
          });
        };

        addMatchScores(allPlayerRatings);
        if (inPrevWeek) {
          addMatchScores(weekPlayerRatings);
        }
      }

      const calculateTop = (
        map: Map<
          string,
          {
            finalTotal: number;
            peerTotal: number;
            adminTotal: number;
            matchCount: number;
          }
        >
      ) =>
        Array.from(map.entries())
          .map(([memberId, data]) => {
            const matches = Math.max(1, data.matchCount);
            const peer = data.peerTotal / matches;
            const admin = data.adminTotal / matches;
            return {
              memberId,
              memberName: members.get(memberId) || t("common.unknown"),
              finalScore: Math.min(data.finalTotal / matches, 10),
              peerScore: peer,
              adminScore: admin,
            };
          })
          .sort((a, b) => b.finalScore - a.finalScore);

      const calculatedRatings = calculateTop(allPlayerRatings)
        .slice(0, 3);

      const sortedMvp = Array.from(allMvpVotes.entries())
        .map(([memberId, voteCount]) => ({
          memberId,
          memberName: members.get(memberId) || t("common.unknown"),
          voteCount,
        }))
        .filter((entry) => entry.voteCount >= MIN_MVP_VOTES)
        .sort((a, b) => b.voteCount - a.voteCount)
        .slice(0, 3);

      const topWeekRatingEntry = calculateTop(weekPlayerRatings)[0];

      const topWeekMvp = Array.from(weekMvpVotes.entries())
        .map(([memberId, voteCount]) => ({
          memberId,
          memberName: members.get(memberId) || t("common.unknown"),
          voteCount,
        }))
        .filter((entry) => entry.voteCount >= MIN_MVP_VOTES)
        .sort((a, b) => b.voteCount - a.voteCount)[0];

      setOverallStats({
        topRatings: calculatedRatings,
        topMvp: sortedMvp,
        isLoading: false,
      });
      setPreviousWeek({
        topRating: topWeekRatingEntry || null,
        topMvp: topWeekMvp || null,
        rangeLabel: prevWeekLabel,
        isLoading: false,
      });
    };

    fetchOverallStats();
  }, [members, groupId]);

  const sortedFinalRatings = useMemo(() => {
    return Array.from(combinedRatings.entries()).sort(
      ([, a], [, b]) => b.finalScore - a.finalScore
    );
  }, [combinedRatings]);

  const statCategories = useMemo(
    () => [
      { key: "goal", icon: "🥅" },
      { key: "assist", icon: "🎯" },
      { key: "save_gk", icon: "🧤" },
      { key: "tackle", icon: "🛡️" },
      { key: "dribble", icon: "🌀" },
      { key: "foul", icon: "⚠️" },
      { key: "yellow", icon: "🟨" },
      { key: "red", icon: "🟥" },
      ...(weights.extras || []).map((ex) => ({
        key: ex.key,
        icon: ex.isNegative ? "⚡" : "✨",
      })),
    ],
    [weights.extras]
  );

  return (
    <PublicPageShell
      backTo={groupPath("public")}
      currentSubPath="public/ratings"
      maxWidth="5xl"
    >
      <div>
        <div className="text-center mb-6 sm:mb-8 animate-fade-up">
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground">
            {t("ratings.pageTitle")}
          </h1>
          <p className="text-sm sm:text-base text-muted-foreground mt-1.5">
            {t("ratings.latestMatch", { date: latestMatchDateLabel || t("ratings.noData") })}
          </p>
          <div className="mt-3">
            <FloatingReactions sport={group?.sport} />
          </div>
        </div>

        <div className="mb-8 grid gap-6 md:grid-cols-2">
          <Card className="shadow-card">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <TrendingUp className="w-5 h-5 text-blue-500" /> {t("ratings.top3MvpTitle")}
              </CardTitle>
              <CardDescription>
                {t("ratings.allMatchesDesc")}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {overallStats.isLoading ? (
                <Loader2 className="h-6 w-6 animate-spin" />
              ) : (
                <div className="space-y-3">
                  {overallStats.topRatings.map((player, index) => (
                    <div
                      key={player.memberId}
                      className="flex justify-between items-center"
                    >
                      <span
                        className={cn(
                          "font-semibold",
                          index === 0 && "text-lg"
                        )}
                      >
                        {index + 1}. {player.memberName}
                      </span>
                      <div className="text-right">
                        <Badge
                          variant={index === 0 ? "default" : "secondary"}
                          className="mb-1"
                        >
                          {t("ratings.scoreOutOf10", { score: player.finalScore.toFixed(2) })}
                        </Badge>
                        <div className="text-[11px] text-muted-foreground">
                          Peer: {player.peerScore.toFixed(2)} /5 • Admin:{" "}
                          {player.adminScore > 0
                            ? `${player.adminScore.toFixed(2)} /5`
                            : t("ratings.notGraded")}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
          <Card className="shadow-card">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Trophy className="w-5 h-5 text-yellow-500" /> {t("ratings.top3ImpressionTitle")}
              </CardTitle>
              <CardDescription>
                {t("ratings.allMatchesDesc")}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {overallStats.isLoading ? (
                <Loader2 className="h-6 w-6 animate-spin" />
              ) : (
                <div className="space-y-3">
                  {overallStats.topMvp.map((player, index) => (
                    <div
                      key={player.memberId}
                      className="flex justify-between items-center"
                    >
                      <span
                        className={cn(
                          "font-semibold",
                          index === 0 && "text-lg"
                        )}
                      >
                        {index + 1}. {player.memberName}
                      </span>
                      <Badge variant={index === 0 ? "default" : "secondary"}>
                        {t("ratings.votesCount", { count: player.voteCount })}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {isLoading ? (
          <div className="text-center">
            <Loader2 className="h-8 w-8 animate-spin mx-auto text-gray-400" />
          </div>
        ) : matches.length === 0 ? (
          <Card className="shadow-card">
            <CardContent className="p-12 text-center">
              <Calendar className="h-12 w-12 mx-auto text-muted-foreground opacity-50" />
              <h3 className="mt-4 text-lg font-semibold">
                {t("ratings.noMatchesTitle")}
              </h3>
              <p className="mt-2 text-sm text-muted-foreground">
                {t("ratings.noMatchesDesc")}
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
            <div className="col-span-12 md:col-span-4">
              <Card className="shadow-card">
                <CardHeader>
                  <CardTitle>{t("ratings.matchDetailsListTitle")}</CardTitle>
                </CardHeader>
                <CardContent className="p-2 space-y-1">
                  {matches.map((match) => (
                    <button
                      key={match.id}
                      onClick={() => {
                        setSelectedMatchId(match.id);
                        setPlayerRatings(new Map());
                        setAdminRatings(new Map());
                        setMvpData([]);
                      }}
                      className={cn(
                        "w-full text-left p-3 rounded-md transition-colors",
                        selectedMatchId === match.id
                          ? "bg-primary text-primary-foreground"
                          : "hover:bg-muted"
                      )}
                    >
                      {t("ratings.matchOnDate", { date: formatMatchDateTime(match.date, lang) })}
                    </button>
                  ))}
                </CardContent>
              </Card>
            </div>
            <div className="col-span-12 md:col-span-8 space-y-6">
              {!selectedMatchId ? (
                <Card className="shadow-card">
                  <CardContent className="p-12 text-center flex flex-col items-center justify-center h-full">
                    <Calendar className="h-12 w-12 mx-auto text-muted-foreground opacity-50" />
                    <h3 className="mt-4 text-lg font-semibold">
                      {t("ratings.viewMatchDetailsTitle")}
                    </h3>
                    <p className="mt-2 text-sm text-muted-foreground">
                      {t("ratings.selectMatchHint")}
                    </p>
                  </CardContent>
                </Card>
              ) : isLoadingDetails ? (
                <Card className="shadow-card">
                  <CardContent className="p-12 text-center flex flex-col items-center justify-center h-full">
                    <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
                    <p className="mt-4 text-sm text-muted-foreground">
                      {t("ratings.loadingDetails")}
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-4">
                  <Card className="shadow-card">
                    <CardHeader>
                      <CardTitle>{t("ratings.liveNotesTitle")}</CardTitle>
                      <CardDescription>
                        {t("ratings.liveNotesDesc")}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {displayTeams.length >= 2 && (
                        <div className={`grid gap-2 ${displayTeams.length >= 3 ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-1 sm:grid-cols-2"}`}>
                          {displayTeams
                            .map(([teamId, teamName]) => (
                              <Card key={teamId} className="p-3 border-dashed">
                                <div className="text-base font-semibold truncate">
                                  {teamName}
                                </div>
                                <div className="text-3xl font-black">
                                  {teamScore.get(teamId) || 0}
                                </div>
                              </Card>
                            ))}
                        </div>
                      )}
                      {isLoadingLive ? (
                        <div className="text-center">
                          <Loader2 className="h-6 w-6 animate-spin mx-auto text-muted-foreground" />
                          <p className="text-sm text-muted-foreground mt-2">
                            {t("ratings.loadingLiveNotes")}
                          </p>
                        </div>
                      ) : liveEvents.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                          {t("ratings.noLiveNotes")}
                        </p>
                      ) : (
                        <>
                          <div className="grid gap-3 md:grid-cols-2">
                            {statCategories.map((item) => {
                              const top = topByField(
                                liveStatsList,
                                item.key as keyof AggregatedStat
                              );
                              const displayList = expandedStats.has(item.key)
                                ? top
                                : top.slice(0, 3);
                              const remainingCount = Math.max(
                                0,
                                top.length - displayList.length
                              );
                              return (
                                <div
                                  key={item.key}
                                  className="border rounded-md p-3"
                                >
                                  <div className="font-semibold mb-2 flex items-center gap-2">
                                    <span>{item.icon}</span>
                                    <span>
                                      {labelFor(item.key) || item.key}
                                    </span>
                                  </div>
                                  {top.length === 0 ? (
                                    <p className="text-xs text-muted-foreground">
                                      {t("ratings.noStatData")}
                                    </p>
                                  ) : (
                                    <div className="space-y-2">
                                      <div className="space-y-1 text-sm">
                                        {displayList.map((stat, idx) => {
                                          const value = stat[
                                            item.key as keyof AggregatedStat
                                          ] as number;
                                          return (
                                            <div
                                              key={stat.memberId + idx}
                                              className="flex justify-between items-center"
                                            >
                                              <span className="flex items-center gap-2 min-w-0">
                                                <MemberAvatar
                                                  name={stat.name}
                                                  avatarUrl={memberAvatars.get(stat.memberId)}
                                                  size="xs"
                                                />
                                                <span className="truncate">{stat.name}</span>
                                              </span>
                                              <Badge
                                                variant="secondary"
                                                className={cn(
                                                  "cursor-default",
                                                  badgeClassFor(item.key)
                                                )}
                                              >
                                                {labelFor(item.key)} {value}
                                              </Badge>
                                            </div>
                                          );
                                        })}
                                      </div>
                                      {remainingCount > 0 && (
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          className="w-full h-7 text-xs"
                                          onClick={() => {
                                            setExpandedStats((prev) => {
                                              const next = new Set(prev);
                                              if (next.has(item.key)) {
                                                next.delete(item.key);
                                              } else {
                                                next.add(item.key);
                                              }
                                              return next;
                                            });
                                          }}
                                        >
                                          {expandedStats.has(item.key)
                                            ? t("ratings.collapse")
                                            : t("ratings.seeMore", { count: remainingCount })}
                                        </Button>
                                      )}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>

                          <div className="space-y-2">
                            <h4 className="font-semibold">{t("ratings.eventsTitle")}</h4>
                            <div className="space-y-1 max-h-72 overflow-y-auto text-sm">
                              {liveEvents.slice(0, 20).map((ev) => {
                                const name =
                                  members.get(ev.memberId || "") || t("common.unknown");
                                return (
                                  <div
                                    key={ev.id}
                                    className="flex items-center justify-between rounded border p-2"
                                  >
                                    <div className="space-y-1">
                                      <div className="font-semibold">
                                        {labelFor(ev.type)}
                                      </div>
                                      <div className="text-xs text-muted-foreground">
                                        {name}
                                      </div>
                                    </div>
                                    <Badge variant="secondary">
                                      {ev.minute !== undefined &&
                                      ev.minute !== null
                                        ? `${ev.minute}'`
                                        : "--"}{" "}
                                      {ev.second !== undefined &&
                                      ev.second !== null
                                        ? `${String(ev.second).padStart(
                                            2,
                                            "0"
                                          )}"`
                                        : ""}
                                    </Badge>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </>
                      )}
                    </CardContent>
                  </Card>

                  <Card className="shadow-card">
                    {!isMatchFullyPaid ? (
                      <CardContent className="p-12 text-center flex flex-col items-center justify-center h-full">
                        <Info className="h-12 w-12 mx-auto text-muted-foreground opacity-50" />
                        <h3 className="mt-4 text-lg font-semibold">
                          {t("ratings.notPublishedTitle")}
                        </h3>
                        <p className="mt-2 text-sm text-muted-foreground">
                          {t("ratings.notPublishedDesc")}
                        </p>
                      </CardContent>
                    ) : mvpData.length === 0 && combinedRatings.size === 0 ? (
                      <CardContent className="p-12 text-center flex flex-col items-center justify-center h-full">
                        <Info className="h-12 w-12 mx-auto text-muted-foreground opacity-50" />
                        <h3 className="mt-4 text-lg font-semibold">
                          {t("ratings.noRatingsTitle")}
                        </h3>
                        <p className="mt-2 text-sm text-muted-foreground">
                          {t("ratings.noRatingsDesc")}
                        </p>
                      </CardContent>
                    ) : (
                      <CardContent className="p-4 space-y-4">
                        {topScoreEntries.length > 0 && (
                          <div className="rounded-md border p-3 bg-muted/50">
                            <div className="flex items-center justify-between">
                              <div className="flex items-center gap-2">
                                <TrendingUp className="w-5 h-5 text-blue-500" />
                                <div className="space-y-1">
                                  <div className="font-semibold">
                                    {t("ratings.mvpTopScoreTitle")}
                                  </div>
                                  <div className="text-sm text-muted-foreground">
                                    {topScoreEntries
                                      .map((entry) => entry.name)
                                      .join(", ")}
                                  </div>
                                  <div className="text-xs text-muted-foreground">
                                    Peer: {topScoreEntries[0].peer.toFixed(2)} /5 ·
                                    Admin:{" "}
                                    {topScoreEntries[0].hasAdmin
                                      ? `${topScoreEntries[0].admin.toFixed(2)} /5`
                                      : t("ratings.notGraded")}
                                    {topScoreEntries.length > 1 &&
                                      ` ${t("ratings.coMvp")}`}
                                  </div>
                                </div>
                              </div>
                              <Badge variant="secondary">
                                {topScoreEntries[0].final.toFixed(2)} / 10
                              </Badge>
                            </div>
                          </div>
                        )}
                        {mvpData.length > 0 && (
                          <Collapsible
                            open={openCollapsible === "mvp"}
                            onOpenChange={() =>
                              setOpenCollapsible(
                                openCollapsible === "mvp" ? null : "mvp"
                              )
                            }
                            className="w-full"
                          >
                            <CollapsibleTrigger asChild>
                              <div className="flex items-center justify-between cursor-pointer p-2 rounded-md hover:bg-muted">
                                <div className="flex items-center gap-2">
                                  <Trophy className="w-5 h-5 text-yellow-500" />
                                  <h4 className="font-semibold">
                                    {t("ratings.impressionVotesTitle")}
                                  </h4>
                                </div>
                                <ChevronDown
                                  className={cn(
                                    "h-5 w-5 transition-transform",
                                    openCollapsible === "mvp" && "rotate-180"
                                  )}
                                />
                              </div>
                            </CollapsibleTrigger>
                            <CollapsibleContent className="py-2 px-4">
                              <div className="space-y-3">
                                {(showAllMvp
                                  ? mvpData
                                  : mvpData.slice(0, 3)
                                ).map((mvp, index) => (
                                  <Dialog key={mvp.mvpId}>
                                    <DialogTrigger asChild>
                                      <div className="flex justify-between items-center cursor-pointer hover:bg-muted p-2 rounded-md">
                                        <span
                                          className={cn(
                                            "font-semibold",
                                            index === 0 && "text-lg"
                                          )}
                                        >
                                          {index + 1}. {mvp.mvpName}
                                        </span>
                                        <Badge
                                          variant={
                                            index === 0
                                              ? "default"
                                              : "secondary"
                                          }
                                        >
                                          {t("ratings.votesCount", { count: mvp.voteCount })}
                                        </Badge>
                                      </div>
                                    </DialogTrigger>
                                    <DialogContent>
                                      <DialogHeader>
                                        <DialogTitle>
                                          {t("ratings.votersFor", { name: mvp.mvpName })}
                                        </DialogTitle>
                                      </DialogHeader>
                                      <ul className="text-sm space-y-2 max-h-60 overflow-y-auto">
                                        {mvp.votedBy.map((voter, i) => (
                                          <li key={i}>{voter}</li>
                                        ))}
                                      </ul>
                                    </DialogContent>
                                  </Dialog>
                                ))}
                              </div>
                              {mvpData.length > 3 && (
                                <div className="mt-4 text-center">
                                  <Button
                                    variant="link"
                                    className="p-0 h-auto"
                                    onClick={() => setShowAllMvp(!showAllMvp)}
                                  >
                                    {showAllMvp ? t("ratings.collapse") : t("ratings.seeAll")}
                                  </Button>
                                </div>
                              )}
                            </CollapsibleContent>
                          </Collapsible>
                        )}
                        {mvpData.length === 0 && (
                          <div className="p-3 text-sm text-muted-foreground">
                            {t("ratings.notEnoughVotes")}
                          </div>
                        )}

                        {combinedRatings.size > 0 && (
                          <div className="space-y-2">
                            <div className="flex items-center gap-2">
                              <TrendingUp className="w-5 h-5 text-blue-500" />
                              <h4 className="font-semibold">
                                {t("ratings.finalTableTitle")}
                              </h4>
                            </div>
                            <Table>
                              <TableHeader>
                                <TableRow>
                                  <TableHead>{t("ratings.colRank")}</TableHead>
                                  <TableHead>{t("ratings.colPlayer")}</TableHead>
                                  <TableHead className="text-right">
                                    Peer /5
                                  </TableHead>
                                  <TableHead className="text-right">
                                    Admin /5
                                  </TableHead>
                                  <TableHead className="text-right">
                                    {t("ratings.colFinal")}
                                  </TableHead>
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {sortedFinalRatings.map(
                                  ([memberId, ratingData], index) => {
                                    const peerScore = ratingData.averageScore;
                                    const adminScore = ratingData.adminScore;
                                    const finalScore = ratingData.finalScore;
                                    const hasAdminScore = ratingData.hasAdminScore;
                                    return (
                                      <Dialog key={memberId}>
                                        <DialogTrigger asChild>
                                          <TableRow className="cursor-pointer">
                                            <TableCell className="font-medium">
                                              {index + 1}
                                            </TableCell>
                                            <TableCell>
                                              {members.get(memberId) ||
                                                t("common.unknown")}
                                            </TableCell>
                                            <TableCell className="text-right">
                                              {ratingData.ratingCount > 0 ? (
                                                <Badge variant="outline">
                                                  {peerScore.toFixed(2)}
                                                </Badge>
                                              ) : (
                                                <span className="text-xs text-muted-foreground">
                                                  {t("ratings.noneYet")}
                                                </span>
                                              )}
                                            </TableCell>
                                            <TableCell className="text-right">
                                              {hasAdminScore ? (
                                                <Badge variant="secondary">
                                                  {adminScore.toFixed(2)}
                                                </Badge>
                                              ) : (
                                                <span className="text-xs text-muted-foreground">
                                                  {t("ratings.notGraded")}
                                                </span>
                                              )}
                                            </TableCell>
                                            <TableCell className="text-right">
                                              <Badge>
                                                {finalScore.toFixed(2)}
                                              </Badge>
                                            </TableCell>
                                          </TableRow>
                                        </DialogTrigger>
                                        <DialogContent>
                                          <DialogHeader>
                                            <DialogTitle>
                                              {t("ratings.scoreDetailsTitle", {
                                                name: members.get(memberId) || t("common.unknown"),
                                              })}
                                            </DialogTitle>
                                          </DialogHeader>
                                          <div className="space-y-3 text-sm">
                                            <div className="flex items-center justify-between">
                                              <span>{t("ratings.finalScoreLabel")}</span>
                                              <Badge>
                                                {finalScore.toFixed(2)} / 10
                                              </Badge>
                                            </div>
                                            <div className="flex items-center justify-between">
                                              <span>Peer</span>
                                              <Badge variant="outline">
                                                {peerScore.toFixed(2)} / 5
                                              </Badge>
                                            </div>
                                            <div className="flex items-center justify-between">
                                              <span>Admin</span>
                                              {hasAdminScore ? (
                                                <Badge variant="secondary">
                                                  {adminScore.toFixed(2)} / 5
                                                </Badge>
                                              ) : (
                                                <span className="text-xs text-muted-foreground">
                                                  {t("ratings.notGraded")}
                                                </span>
                                              )}
                                            </div>
                                            <div className="pt-2 border-t">
                                              <div className="font-medium mb-2">
                                                {t("ratings.peerDetailsTitle")}
                                              </div>
                                              {ratingData.details.length ===
                                              0 ? (
                                                <p className="text-xs text-muted-foreground">
                                                  {t("ratings.noPeerRatings")}
                                                </p>
                                              ) : (
                                                <ul className="space-y-2 max-h-60 overflow-y-auto">
                                                  {ratingData.details.map(
                                                    (d, i) => (
                                                      <li
                                                        key={i}
                                                        className="flex justify-between"
                                                      >
                                                        <span>{d.ratedBy}</span>
                                                        <strong>
                                                          {t("ratings.pointsValue", { score: d.score })}
                                                        </strong>
                                                      </li>
                                                    )
                                                  )}
                                                </ul>
                                              )}
                                            </div>
                                          </div>
                                        </DialogContent>
                                      </Dialog>
                                    );
                                  }
                                )}
                              </TableBody>
                            </Table>
                          </div>
                        )}
                      </CardContent>
                    )}
                  </Card>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </PublicPageShell>
  );
};

export default PublicRatings;
