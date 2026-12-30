import React, { useState, useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import {
  doc,
  onSnapshot,
  collection,
  query,
  where,
  getDocs,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { hasFeature } from "@/lib/features";
import { MemberAvatar } from "@/components/MemberAvatar";
import { getGroupEmoji, getMatchNoun } from "@/lib/groups";
import {
  MemberEloStats,
  GroupEloSnapshot,
  MemberParticipationStats,
  GroupParticipationSnapshot,
  computeParticipationSnapshot,
  TIER_CONFIG,
  EloTier,
} from "@/lib/elo";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Trophy,
  ArrowLeft,
  Flame,
  Search,
  History,
  TrendingUp,
  Award,
  Sparkles,
  Zap,
  Target,
  ShieldAlert,
  ChevronRight,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useLanguage } from "@/contexts/LanguageContext";
import { PublicPageShell } from "@/components/PublicPageShell";

const PublicElo: React.FC = () => {
  const { groupId, group } = useGroup();
  if (hasFeature(groupId, group, "participationLeaderboard")) {
    return <PublicParticipationLeaderboard />;
  }
  return <FootballPublicElo />;
};

const FootballPublicElo: React.FC = () => {
  const { groupId, group } = useGroup();
  const groupPath = useGroupPath();
  const { t, lang, intlLocale } = useLanguage();
  const [snapshot, setSnapshot] = useState<GroupEloSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTier, setSelectedTier] = useState<string>("all");
  const [sortBy, setSortBy] = useState<"elo" | "winRate" | "matches">("elo");
  const [selectedMember, setSelectedMember] = useState<MemberEloStats | null>(
    null,
  );
  const [isModalOpen, setIsModalOpen] = useState(false);

  useEffect(() => {
    if (!groupId) return;
    const cacheKey = `bun_pay_elo_cache_v1:${groupId}`;
    let hasCached = false;
    try {
      const raw = localStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw) as GroupEloSnapshot;
        if (parsed && Array.isArray(parsed.rankings)) {
          setSnapshot(parsed);
          setLoading(false);
          hasCached = true;
        }
      }
    } catch {}
    if (!hasCached) setLoading(true);

    const statsRef = doc(db, "groups", groupId, "stats", "elo");
    const unsubscribe = onSnapshot(
      statsRef,
      (docSnap) => {
        if (docSnap.exists()) {
          const next = docSnap.data() as GroupEloSnapshot;
          setSnapshot(next);
          setLoading(false);
          try {
            localStorage.setItem(cacheKey, JSON.stringify(next));
          } catch {}
        } else {
          loadFromMembersCollection();
        }
      },
      (error) => {
        console.warn("Snapshot subscription notice:", error.message);
        loadFromMembersCollection();
      },
    );

    const loadFromMembersCollection = async () => {
      try {
        const snap = await getDocs(
          query(collection(db, "members"), where("groupId", "==", groupId)),
        );
        const membersList: MemberEloStats[] = snap.docs
          .filter((d) => !d.data().isOpponent)
          .map((d) => {
            const data = d.data();
            return {
              memberId: d.id,
              name: data.name || t("common.player"),
              nickname: data.nickname || "",
              avatarUrl: data.avatarUrl || data.accountAvatarUrl,
              inactive: !!data.inactive,
              elo: typeof data.elo === "number" ? data.elo : 1000,
              rank: data.eloRank || 0,
              tier: data.eloTier || "silver",
              matchesPlayed: data.matchesPlayed || 0,
              wins: data.wins || 0,
              draws: data.draws || 0,
              losses: data.losses || 0,
              winRate: data.winRate || 0,
              recentForm: data.recentForm || [],
              lastDelta: data.lastDelta || 0,
              history: data.eloHistory || [],
            } as MemberEloStats;
          })
          .filter((m) => !m.inactive)
          .sort((a, b) => b.elo - a.elo);

        membersList.forEach((m, idx) => {
          m.rank = idx + 1;
        });

        setSnapshot({
          groupId,
          updatedAt: new Date().toISOString(),
          totalMatchesProcessed: 0,
          rankings: membersList,
        });
      } catch (err) {
        console.error("Error loading members for Elo:", err);
      } finally {
        setLoading(false);
      }
    };

    return () => unsubscribe();
  }, [groupId]);

  const rawRankings = useMemo(
    () =>
      (snapshot?.rankings || []).filter(
        (m) => !m.inactive && m.matchesPlayed > 0,
      ),
    [snapshot],
  );

  // Highlight Stats
  const topPlayer = useMemo(() => rawRankings[0] || null, [rawRankings]);
  const bestWinratePlayer = useMemo(() => {
    const qualified = rawRankings.filter((m) => m.matchesPlayed >= 5);
    if (qualified.length === 0) return null;
    return [...qualified].sort((a, b) => b.winRate - a.winRate)[0];
  }, [rawRankings]);

  const hotStreakPlayer = useMemo(() => {
    const withWins = rawRankings.filter((m) => m.recentForm.length >= 3);
    if (withWins.length === 0) return null;
    return [...withWins].sort((a, b) => {
      const aWins = a.recentForm.filter((f) => f === "W").length;
      const bWins = b.recentForm.filter((f) => f === "W").length;
      return bWins - aWins;
    })[0];
  }, [rawRankings]);

  // Filter and Sort
  const processedRankings = useMemo(() => {
    let list = [...rawRankings];

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          (m.nickname && m.nickname.toLowerCase().includes(q)),
      );
    }

    if (selectedTier !== "all") {
      list = list.filter((m) => m.tier === selectedTier);
    }

    if (sortBy === "winRate") {
      list.sort((a, b) => {
        if (b.winRate !== a.winRate) return b.winRate - a.winRate;
        return b.elo - a.elo;
      });
    } else if (sortBy === "matches") {
      list.sort((a, b) => {
        if (b.matchesPlayed !== a.matchesPlayed)
          return b.matchesPlayed - a.matchesPlayed;
        return b.elo - a.elo;
      });
    } else {
      list.sort((a, b) => b.elo - a.elo);
    }

    return list;
  }, [rawRankings, searchQuery, selectedTier, sortBy]);

  const handleOpenMember = (member: MemberEloStats) => {
    setSelectedMember(member);
    setIsModalOpen(true);
  };

  const renderFormBadge = (formChar: "W" | "D" | "L", idx: number) => {
    const isW = formChar === "W";
    const isD = formChar === "D";
    return (
      <span
        key={idx}
        title={isW ? t("elo.winLabel") : isD ? t("elo.drawLabel") : t("elo.lossLabel")}
        className={cn(
          "inline-flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-bold shadow-xs",
          isW && "bg-emerald-500 text-white",
          isD && "bg-amber-500 text-white",
          !isW && !isD && "bg-rose-500 text-white",
        )}
      >
        {isW ? "W" : isD ? "D" : "L"}
      </span>
    );
  };

  return (
    <PublicPageShell
      backTo={groupPath("public")}
      currentSubPath="public/elo"
      maxWidth="5xl"
    >
      <div className="space-y-6">
        {/* Hero Header */}
        <div className="text-center space-y-3 py-1">
          <div className="inline-flex p-3 bg-gradient-to-tr from-amber-500 via-orange-500 to-yellow-400 rounded-2xl shadow-lg text-white">
            <Trophy className="h-9 w-9" />
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold text-foreground tracking-tight">
            {t("elo.title")}
          </h1>
          <p className="text-sm sm:text-base text-muted-foreground max-w-lg mx-auto">
            {t("publicElo.heroDesc", { noun: getMatchNoun(group?.sport, lang).single })}
          </p>
        </div>

        {/* Highlights Row */}
        {!loading && rawRankings.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Top 1 */}
            {topPlayer && (
              <Card
                onClick={() => handleOpenMember(topPlayer)}
                style={{ animationDelay: "40ms" }}
                className="foil-card animate-fade-up cursor-pointer bg-gradient-to-br from-amber-500/10 via-amber-500/5 to-transparent border-amber-500/30 hover:border-amber-500/60 active:scale-[0.98] transition-all shadow-sm"
              >
                <CardContent className="p-4 flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-300">
                    <CrownIcon className="h-6 w-6" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-amber-700 dark:text-amber-400 font-semibold">
                      {t("publicElo.eloChampion")}
                    </p>
                    <p className="font-bold text-base text-foreground truncate">
                      {topPlayer.name}
                    </p>
                    <p className="text-xs font-black text-amber-600">
                      {topPlayer.elo} ELO ({topPlayer.winRate}% WR)
                    </p>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Best Winrate */}
            {bestWinratePlayer && (
              <Card
                onClick={() => handleOpenMember(bestWinratePlayer)}
                style={{ animationDelay: "100ms" }}
                className="foil-card animate-fade-up cursor-pointer bg-gradient-to-br from-emerald-500/10 via-emerald-500/5 to-transparent border-emerald-500/30 hover:border-emerald-500/60 active:scale-[0.98] transition-all shadow-sm"
              >
                <CardContent className="p-4 flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-emerald-500/20 text-emerald-600 dark:text-emerald-300">
                    <Target className="h-6 w-6" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-emerald-700 dark:text-emerald-400 font-semibold">
                      {t("publicElo.bestWinrate")}
                    </p>
                    <p className="font-bold text-base text-foreground break-words line-clamp-2 leading-snug">
                      {bestWinratePlayer.name}
                    </p>
                    <p className="text-xs font-black text-emerald-600">
                      {bestWinratePlayer.winRate}% ({bestWinratePlayer.wins}/
                      {bestWinratePlayer.matchesPlayed} {t("common.matches")})
                    </p>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Hot Streak */}
            {hotStreakPlayer && (
              <Card
                onClick={() => handleOpenMember(hotStreakPlayer)}
                style={{ animationDelay: "160ms" }}
                className="foil-card animate-fade-up cursor-pointer bg-gradient-to-br from-rose-500/10 via-rose-500/5 to-transparent border-rose-500/30 hover:border-rose-500/60 active:scale-[0.98] transition-all shadow-sm"
              >
                <CardContent className="p-4 flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-rose-500/20 text-rose-600 dark:text-rose-300">
                    <Flame className="h-6 w-6" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-rose-700 dark:text-rose-400 font-semibold">
                      {t("publicElo.hotStreak")}
                    </p>
                    <p className="font-bold text-base text-foreground break-words line-clamp-2 leading-snug">
                      {hotStreakPlayer.name}
                    </p>
                    <div className="flex items-center gap-1 mt-0.5">
                      {hotStreakPlayer.recentForm
                        .slice(-4)
                        .map((f, i) => renderFormBadge(f, i))}
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        )}

        {/* Filter & Search Bar */}
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder={t("publicElo.searchPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 h-10 bg-background"
            />
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0">
            {/* Tier Filters */}
            <div className="flex items-center bg-muted/60 p-1 rounded-lg border text-xs shrink-0">
              <button
                onClick={() => setSelectedTier("all")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-all",
                  selectedTier === "all"
                    ? "bg-background text-foreground shadow-xs font-bold"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("publicElo.allCount", { count: rawRankings.length })}
              </button>
              {(["master", "diamond", "gold", "silver"] as EloTier[]).map(
                (tierKey) => (
                  <button
                    key={tierKey}
                    onClick={() => setSelectedTier(tierKey)}
                    className={cn(
                      "px-2 py-1 rounded-md font-medium transition-all",
                      selectedTier === tierKey
                        ? "bg-background text-foreground shadow-xs font-bold"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {TIER_CONFIG[tierKey].icon} {t(`elo.tiers.${tierKey}` as any)}
                  </button>
                ),
              )}
            </div>

            {/* Sort Toggle */}
            <div className="flex items-center bg-muted/60 p-1 rounded-lg border text-xs shrink-0">
              <button
                onClick={() => setSortBy("elo")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-all",
                  sortBy === "elo"
                    ? "bg-background text-foreground shadow-xs font-bold"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                ELO
              </button>
              <button
                onClick={() => setSortBy("winRate")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-all",
                  sortBy === "winRate"
                    ? "bg-background text-foreground shadow-xs font-bold"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("publicElo.sortWinRate")}
              </button>
              <button
                onClick={() => setSortBy("matches")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-all",
                  sortBy === "matches"
                    ? "bg-background text-foreground shadow-xs font-bold"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t("publicElo.sortMatches")}
              </button>
            </div>
          </div>
        </div>

        {/* Full Leaderboard Card */}
        <Card className="shadow-card border-border/60">
          <CardHeader className="pb-3 border-b">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-lg">{t("publicElo.memberRankingsTitle")}</CardTitle>
                <CardDescription className="text-xs">
                  {t("publicElo.showingActive", { count: processedRankings.length })}
                </CardDescription>
              </div>

              {snapshot?.totalMatchesProcessed ? (
                <Badge variant="outline" className="text-xs font-normal">
                  {t("publicElo.syncedMatches", { count: snapshot.totalMatchesProcessed })}
                </Badge>
              ) : null}
            </div>
          </CardHeader>

          <CardContent className="p-0">
            {loading ? (
              <div className="py-16 text-center text-muted-foreground space-y-2">
                <Sparkles className="h-6 w-6 animate-spin mx-auto text-amber-500" />
                <p className="text-sm">{t("publicElo.loadingRankings")}</p>
              </div>
            ) : processedRankings.length === 0 ? (
              <div className="py-12 text-center text-muted-foreground">
                <p className="text-sm">{t("publicElo.noMatchingPlayers")}</p>
              </div>
            ) : (
              <div className="divide-y divide-border/50">
                {processedRankings.map((member) => {
                  const tier = TIER_CONFIG[member.tier] || TIER_CONFIG.silver;
                  return (
                    <div
                      key={member.memberId}
                      onClick={() => handleOpenMember(member)}
                      className="p-3 sm:px-4 flex items-center gap-3 hover:bg-muted/40 cursor-pointer transition-colors"
                    >
                      {/* Left: Rank & Avatar */}
                      <span
                        className={cn(
                          "w-7 shrink-0 text-center font-extrabold text-sm sm:text-base",
                          member.rank === 1 && "text-amber-500 font-black",
                          member.rank === 2 && "text-slate-500 dark:text-slate-300 font-black",
                          member.rank === 3 && "text-amber-700 font-black",
                          member.rank > 3 && "text-muted-foreground font-bold"
                        )}
                      >
                        #{member.rank}
                      </span>

                      <MemberAvatar
                        name={member.name}
                        avatarUrl={member.avatarUrl}
                        size="md"
                        className="w-9 h-9 shadow-inner"
                        fallbackClassName="bg-gradient-to-tr from-muted-foreground/20 to-muted font-bold text-xs text-foreground"
                      />

                      {/* Middle & Full Width: 2 Balanced Rows */}
                      <div className="flex-1 min-w-0 space-y-1">
                        {/* Row 1: Name, Nickname & Tier on left | Elo & Delta on right */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-bold text-sm sm:text-base text-foreground truncate">
                              {member.name}
                            </span>
                            {member.nickname && (
                              <span className="text-xs text-muted-foreground truncate hidden xs:inline sm:inline">
                                ({member.nickname})
                              </span>
                            )}
                            <Badge
                              variant="outline"
                              className={cn(
                                "text-[10px] px-1.5 py-0 h-4 font-normal shrink-0",
                                tier.bgBadge,
                              )}
                            >
                              {t(`elo.tiers.${member.tier}` as any)}
                            </Badge>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="font-black text-base sm:text-lg text-foreground">
                              {member.elo}
                            </span>
                            {member.lastDelta !== undefined &&
                              member.lastDelta !== 0 && (
                                <span
                                  className={cn(
                                    "text-xs font-bold px-1.5 py-0.5 rounded",
                                    member.lastDelta > 0
                                      ? "text-emerald-700 bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300"
                                      : "text-rose-700 bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300",
                                  )}
                                >
                                  {member.lastDelta > 0
                                    ? `+${member.lastDelta}`
                                    : member.lastDelta}
                                </span>
                              )}
                          </div>
                        </div>

                        {/* Row 2: Match stats on left | Form badges on right */}
                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <div className="flex items-center gap-1.5 min-w-0 text-[11px] sm:text-xs">
                            <span className="whitespace-nowrap font-medium">{member.matchesPlayed} {t("common.matches")}</span>
                            <span>•</span>
                            <span className="whitespace-nowrap text-emerald-600 font-semibold">{member.wins}{t("elo.winShort")}</span>
                            <span className="whitespace-nowrap">{member.draws}{t("elo.drawShort")}</span>
                            <span className="whitespace-nowrap text-rose-500">{member.losses}{t("elo.lossShort")}</span>
                            <span>•</span>
                            <span className="whitespace-nowrap font-medium text-foreground">{member.winRate}% WR</span>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            {member.recentForm.slice(-4).map((f, i) => renderFormBadge(f, i))}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* DETAILED PLAYER MODAL */}
      <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
        <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
          {selectedMember && (
            <>
              <DialogHeader>
                <div className="flex items-center gap-3">
                  <MemberAvatar
                    name={selectedMember.name}
                    avatarUrl={selectedMember.avatarUrl}
                    size="lg"
                    className="shadow-sm"
                    fallbackClassName="bg-gradient-to-tr from-amber-400 to-orange-500 text-white font-extrabold text-lg"
                  />
                  <div>
                    <div className="flex items-center gap-2">
                      <DialogTitle className="text-lg font-bold">
                        {selectedMember.name}
                      </DialogTitle>
                      <Badge
                        className={cn(
                          "text-xs font-semibold",
                          TIER_CONFIG[selectedMember.tier]?.bgBadge,
                        )}
                      >
                        {TIER_CONFIG[selectedMember.tier]?.icon}{" "}
                        {t(`elo.tiers.${selectedMember.tier}` as any)}
                      </Badge>
                    </div>
                    {selectedMember.nickname && (
                      <DialogDescription className="text-xs">
                        {t("elo.nickname", { nickname: selectedMember.nickname })}
                      </DialogDescription>
                    )}
                  </div>
                </div>
              </DialogHeader>

              {/* Stats Overview Grid */}
              <div className="grid grid-cols-3 gap-2.5 my-3">
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-center">
                  <p className="text-xs text-muted-foreground">{t("elo.currentRank")}</p>
                  <p className="text-2xl font-black text-amber-600 dark:text-amber-400">
                    #{selectedMember.rank}
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-primary/10 border border-primary/20 text-center">
                  <p className="text-xs text-muted-foreground">{t("elo.eloPoints")}</p>
                  <p className="text-2xl font-black text-primary">
                    {selectedMember.elo}
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-center">
                  <p className="text-xs text-muted-foreground">{t("elo.winRate")}</p>
                  <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400">
                    {selectedMember.winRate}%
                  </p>
                </div>
              </div>

              {/* Detailed Breakdown */}
              <div className="space-y-2 text-sm bg-muted/40 p-3 rounded-xl border">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">
                    {t("elo.totalMatches")}
                  </span>
                  <span className="font-bold">
                    {selectedMember.matchesPlayed} {t("common.matches")}
                  </span>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">
                    {t("elo.detailedResults")}
                  </span>
                  <div className="flex items-center gap-2 font-medium">
                    <span className="text-emerald-600">
                      {selectedMember.wins} {t("elo.winLabel")}
                    </span>
                    <span>•</span>
                    <span className="text-amber-600">
                      {selectedMember.draws} {t("elo.drawLabel")}
                    </span>
                    <span>•</span>
                    <span className="text-rose-600">
                      {selectedMember.losses} {t("elo.lossLabel")}
                    </span>
                  </div>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">
                    {t("publicElo.recentForm")}
                  </span>
                  <div className="flex items-center gap-1">
                    {selectedMember.recentForm.length > 0 ? (
                      selectedMember.recentForm.map((f, i) =>
                        renderFormBadge(f, i),
                      )
                    ) : (
                      <span className="text-muted-foreground">{t("elo.noneYet")}</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Match History Timeline */}
              <div className="space-y-2 mt-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <History className="h-4 w-4 text-primary" />
                  <span>{t("elo.historyTitle")}</span>
                </div>

                {selectedMember.history && selectedMember.history.length > 0 ? (
                  <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                    {[...selectedMember.history].reverse().map((h, idx) => {
                      const isWin = h.result === "WIN";
                      const isDraw = h.result === "DRAW";
                      const isDecay = h.result === "DECAY";
                      return (
                        <div
                          key={idx}
                          className="flex items-center justify-between p-2.5 rounded-lg border bg-background/80 text-xs gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <Badge
                                variant={
                                  isWin
                                    ? "default"
                                    : isDraw || isDecay
                                      ? "secondary"
                                      : "destructive"
                                }
                                className={cn(
                                  "text-[10px] font-bold px-1.5 py-0 h-4.5",
                                  isWin &&
                                    "bg-emerald-600 hover:bg-emerald-600 text-white",
                                  isDraw &&
                                    "bg-amber-500 hover:bg-amber-500 text-white",
                                  isDecay &&
                                    "bg-slate-500 hover:bg-slate-500 text-white",
                                  !isWin &&
                                    !isDraw &&
                                    !isDecay &&
                                    "bg-rose-600 hover:bg-rose-600 text-white",
                                )}
                              >
                                {isWin ? t("elo.winUpper") : isDraw ? t("elo.drawUpper") : isDecay ? "DECAY" : t("elo.lossUpper")}
                              </Badge>
                              <span className="font-medium text-foreground truncate">
                                {isDecay ? h.teamName : `${h.teamName} vs ${h.opponentName}`}
                              </span>
                            </div>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              {h.date
                                ? new Date(h.date).toLocaleDateString(intlLocale)
                                : t("common.match")}
                              {h.scoreLabel && (isDecay ? ` • ${h.scoreLabel}` : ` • ${t("elo.scoreRatio", { label: h.scoreLabel })}`)}
                            </p>
                          </div>

                          <div className="text-right shrink-0">
                            <span
                              className={cn(
                                "font-extrabold text-xs block",
                                h.delta > 0
                                  ? "text-emerald-600"
                                  : h.delta < 0
                                    ? "text-rose-600"
                                    : "text-muted-foreground",
                              )}
                            >
                              {h.delta > 0 ? `+${h.delta}` : h.delta}
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              → {h.newElo}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground text-center py-4">
                    {t("elo.noHistory")}
                  </p>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </PublicPageShell>
  );
};

function CrownIcon(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg
      {...props}
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7zm3 16h14" />
    </svg>
  );
}

const PublicParticipationLeaderboard: React.FC = () => {
  const { groupId, group } = useGroup();
  const groupPath = useGroupPath();
  const { t, lang, intlLocale } = useLanguage();
  const [snapshot, setSnapshot] = useState<GroupParticipationSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTier, setSelectedTier] = useState<string>("all");
  const [sortBy, setSortBy] = useState<"sessions" | "rate" | "streak">("sessions");
  const [selectedMember, setSelectedMember] = useState<MemberParticipationStats | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  useEffect(() => {
    if (!groupId) return;
    let active = true;
    const cacheKey = `bun_pay_participation_cache_v1:${groupId}`;
    let hasCached = false;
    try {
      const raw = localStorage.getItem(cacheKey);
      if (raw) {
        const parsed = JSON.parse(raw) as GroupParticipationSnapshot;
        if (parsed && Array.isArray(parsed.rankings)) {
          setSnapshot(parsed);
          setLoading(false);
          hasCached = true;
        }
      }
    } catch {}
    if (!hasCached) setLoading(true);

    const loadFromFirestore = async () => {
      try {
        const [membersSnap, matchesSnap] = await Promise.all([
          getDocs(query(collection(db, "members"), where("groupId", "==", groupId))),
          getDocs(query(collection(db, "matches"), where("groupId", "==", groupId))),
        ]);
        const membersList = membersSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
        const matchesList = matchesSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
        const sharesByMatchId: Record<string, Array<{ memberId?: string }>> = {};
        const matchesNeedingShares = matchesList.filter((m) => {
          if (m.isDeleted || m.isTest) return false;
          if (m.status && m.status !== "PUBLISHED") return false;
          const hasTeamMembers = (m.teamsConfig || []).some(
            (team: any) => Array.isArray(team?.members) && team.members.length > 0
          );
          return !hasTeamMembers;
        });
        await Promise.all(
          matchesNeedingShares.map(async (m) => {
            const sSnap = await getDocs(collection(db, "matches", m.id, "shares"));
            sharesByMatchId[m.id] = sSnap.docs.map((sd) => ({ memberId: sd.data().memberId }));
          })
        );
        const computed = computeParticipationSnapshot(
          groupId,
          membersList,
          matchesList,
          sharesByMatchId,
          t("common.player")
        );
        if (!active) return;
        setSnapshot(computed);
        try {
          localStorage.setItem(cacheKey, JSON.stringify(computed));
        } catch {}
      } catch (err) {
        console.error("Error loading participation leaderboard:", err);
      } finally {
        if (active) setLoading(false);
      }
    };

    const statsRef = doc(db, "groups", groupId, "stats", "participation");
    const unsubscribe = onSnapshot(
      statsRef,
      (docSnap) => {
        if (!active) return;
        if (docSnap.exists()) {
          const next = docSnap.data() as GroupParticipationSnapshot;
          setSnapshot(next);
          setLoading(false);
          try {
            localStorage.setItem(cacheKey, JSON.stringify(next));
          } catch {}
        } else {
          void loadFromFirestore();
        }
      },
      () => {
        if (active) void loadFromFirestore();
      }
    );

    return () => {
      active = false;
      unsubscribe();
    };
  }, [groupId]);

  const rawRankings = useMemo(
    () => (snapshot?.rankings || []).filter((m) => !m.inactive && m.sessionsPlayed > 0),
    [snapshot]
  );

  const topPlayer = useMemo(() => rawRankings[0] || null, [rawRankings]);
  const bestRatePlayer = useMemo(() => {
    if (rawRankings.length === 0) return null;
    return [...rawRankings].sort((a, b) => {
      if (b.attendanceRate !== a.attendanceRate) return b.attendanceRate - a.attendanceRate;
      return b.sessionsPlayed - a.sessionsPlayed;
    })[0];
  }, [rawRankings]);
  const longestStreakPlayer = useMemo(() => {
    if (rawRankings.length === 0) return null;
    return [...rawRankings].sort((a, b) => {
      if (b.longestStreak !== a.longestStreak) return b.longestStreak - a.longestStreak;
      return b.currentStreak - a.currentStreak;
    })[0];
  }, [rawRankings]);

  const processedRankings = useMemo(() => {
    let list = [...rawRankings];
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (m) =>
          m.name.toLowerCase().includes(q) ||
          (m.nickname && m.nickname.toLowerCase().includes(q))
      );
    }
    if (selectedTier !== "all") {
      list = list.filter((m) => m.tier === selectedTier);
    }
    if (sortBy === "rate") {
      list.sort((a, b) => {
        if (b.attendanceRate !== a.attendanceRate) return b.attendanceRate - a.attendanceRate;
        return b.sessionsPlayed - a.sessionsPlayed;
      });
    } else if (sortBy === "streak") {
      list.sort((a, b) => {
        if (b.currentStreak !== a.currentStreak) return b.currentStreak - a.currentStreak;
        if (b.longestStreak !== a.longestStreak) return b.longestStreak - a.longestStreak;
        return b.sessionsPlayed - a.sessionsPlayed;
      });
    } else {
      list.sort((a, b) => a.rank - b.rank);
    }
    return list;
  }, [rawRankings, searchQuery, selectedTier, sortBy]);

  const handleOpenMember = (member: MemberParticipationStats) => {
    setSelectedMember(member);
    setIsModalOpen(true);
  };

  const renderFormBadge = (formChar: "P" | "A", idx: number) => {
    const isPresent = formChar === "P";
    return (
      <span
        key={idx}
        title={isPresent ? t("participation.presentLabel") : t("participation.absentLabel")}
        className={cn(
          "inline-flex items-center justify-center w-5 h-5 rounded-full text-[10px] font-bold shadow-xs",
          isPresent
            ? "bg-emerald-500 text-white"
            : "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
        )}
      >
        {isPresent ? t("participation.presentShort") : t("participation.absentShort")}
      </span>
    );
  };

  return (
    <PublicPageShell
      backTo={groupPath("public")}
      currentSubPath="public/elo"
      maxWidth="5xl"
    >
      <div className="space-y-6">
        {/* Hero Header */}
        <div className="text-center space-y-3 py-1">
          <div className="inline-flex p-3 bg-gradient-to-tr from-amber-500 via-orange-500 to-yellow-400 rounded-2xl shadow-lg text-white">
            <Trophy className="h-9 w-9" />
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold text-foreground tracking-tight">
            {t("participation.title")}
          </h1>
          <p className="text-sm sm:text-base text-muted-foreground max-w-lg mx-auto">
            {t("participation.heroDesc", { noun: getMatchNoun(group?.sport, lang).single })}
          </p>
        </div>

        {/* Highlights Row (Same foil-card & animate-fade-up effects as Football ELO) */}
        {!loading && rawRankings.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {topPlayer && (
              <Card
                onClick={() => handleOpenMember(topPlayer)}
                style={{ animationDelay: "40ms" }}
                className="foil-card animate-fade-up cursor-pointer bg-gradient-to-br from-amber-500/10 via-amber-500/5 to-transparent border-amber-500/30 hover:border-amber-500/60 active:scale-[0.98] transition-all shadow-sm"
              >
                <CardContent className="p-4 flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-300">
                    <CrownIcon className="h-6 w-6" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-amber-700 dark:text-amber-400 font-semibold">
                      {t("participation.topAttendance")}
                    </p>
                    <p className="font-bold text-base text-foreground truncate">
                      {topPlayer.name}
                    </p>
                    <p className="text-xs font-black text-amber-600">
                      {topPlayer.sessionsPlayed}/{topPlayer.totalSessions} {t("participation.sessionsUnit")} ({topPlayer.attendanceRate}%)
                    </p>
                  </div>
                </CardContent>
              </Card>
            )}

            {bestRatePlayer && (
              <Card
                onClick={() => handleOpenMember(bestRatePlayer)}
                style={{ animationDelay: "100ms" }}
                className="foil-card animate-fade-up cursor-pointer bg-gradient-to-br from-emerald-500/10 via-emerald-500/5 to-transparent border-emerald-500/30 hover:border-emerald-500/60 active:scale-[0.98] transition-all shadow-sm"
              >
                <CardContent className="p-4 flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-emerald-500/20 text-emerald-600 dark:text-emerald-300">
                    <Target className="h-6 w-6" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-emerald-700 dark:text-emerald-400 font-semibold">
                      {t("participation.bestRate")}
                    </p>
                    <p className="font-bold text-base text-foreground break-words line-clamp-2 leading-snug">
                      {bestRatePlayer.name}
                    </p>
                    <p className="text-xs font-black text-emerald-600">
                      {bestRatePlayer.attendanceRate}% ({bestRatePlayer.sessionsPlayed}/{bestRatePlayer.totalSessions})
                    </p>
                  </div>
                </CardContent>
              </Card>
            )}

            {longestStreakPlayer && (
              <Card
                onClick={() => handleOpenMember(longestStreakPlayer)}
                style={{ animationDelay: "160ms" }}
                className="foil-card animate-fade-up cursor-pointer bg-gradient-to-br from-rose-500/10 via-rose-500/5 to-transparent border-rose-500/30 hover:border-rose-500/60 active:scale-[0.98] transition-all shadow-sm"
              >
                <CardContent className="p-4 flex items-center gap-3">
                  <div className="p-2.5 rounded-xl bg-rose-500/20 text-rose-600 dark:text-rose-300">
                    <Flame className="h-6 w-6" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs text-rose-700 dark:text-rose-400 font-semibold">
                      {t("participation.longestStreakTitle")}
                    </p>
                    <p className="font-bold text-base text-foreground break-words line-clamp-2 leading-snug">
                      {longestStreakPlayer.name}
                    </p>
                    <p className="text-xs font-black text-rose-600">
                      {t("participation.streakUnit", { count: longestStreakPlayer.longestStreak })}
                    </p>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        )}

        {/* Filter & Search Bar */}
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder={t("publicElo.searchPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 h-10 bg-background"
            />
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0">
            <div className="flex items-center bg-muted/60 p-1 rounded-lg border text-xs shrink-0">
              <button
                onClick={() => setSelectedTier("all")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-all",
                  selectedTier === "all"
                    ? "bg-background text-foreground shadow-xs font-bold"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("publicElo.allCount", { count: rawRankings.length })}
              </button>
              {(["master", "diamond", "gold", "silver"] as EloTier[]).map((tierKey) => (
                <button
                  key={tierKey}
                  onClick={() => setSelectedTier(tierKey)}
                  className={cn(
                    "px-2 py-1 rounded-md font-medium transition-all",
                    selectedTier === tierKey
                      ? "bg-background text-foreground shadow-xs font-bold"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {TIER_CONFIG[tierKey].icon} {t(`elo.tiers.${tierKey}` as any)}
                </button>
              ))}
            </div>

            <div className="flex items-center bg-muted/60 p-1 rounded-lg border text-xs shrink-0">
              <button
                onClick={() => setSortBy("sessions")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-all",
                  sortBy === "sessions"
                    ? "bg-background text-foreground shadow-xs font-bold"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("participation.sortSessions")}
              </button>
              <button
                onClick={() => setSortBy("rate")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-all",
                  sortBy === "rate"
                    ? "bg-background text-foreground shadow-xs font-bold"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("participation.sortRate")}
              </button>
              <button
                onClick={() => setSortBy("streak")}
                className={cn(
                  "px-2.5 py-1 rounded-md font-medium transition-all",
                  sortBy === "streak"
                    ? "bg-background text-foreground shadow-xs font-bold"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {t("participation.sortStreak")}
              </button>
            </div>
          </div>
        </div>

        {/* Full Leaderboard Card */}
        <Card className="shadow-card border-border/60">
          <CardHeader className="pb-3 border-b">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-lg">{t("publicElo.memberRankingsTitle")}</CardTitle>
                <CardDescription className="text-xs">
                  {t("participation.showingActive", { count: processedRankings.length })}
                </CardDescription>
              </div>
              {snapshot?.totalMatchesProcessed ? (
                <Badge variant="outline" className="text-xs font-normal">
                  {t("participation.syncedSessions", { count: snapshot.totalMatchesProcessed })}
                </Badge>
              ) : null}
            </div>
          </CardHeader>

          <CardContent className="p-0">
            {loading ? (
              <div className="py-16 text-center text-muted-foreground space-y-2">
                <Sparkles className="h-6 w-6 animate-spin mx-auto text-amber-500" />
                <p className="text-sm">{t("participation.loading")}</p>
              </div>
            ) : processedRankings.length === 0 ? (
              <div className="py-12 text-center text-muted-foreground">
                <p className="text-sm">{t("participation.noMatchingPlayers")}</p>
              </div>
            ) : (
              <div className="divide-y divide-border/50">
                {processedRankings.map((member, idx) => {
                  const tier = TIER_CONFIG[member.tier] || TIER_CONFIG.silver;
                  return (
                    <div
                      key={member.memberId}
                      onClick={() => handleOpenMember(member)}
                      style={{ animationDelay: `${Math.min(idx, 12) * 35}ms` }}
                      className="animate-fade-up p-3 sm:px-4 flex items-center gap-3 hover:bg-muted/40 cursor-pointer transition-colors"
                    >
                      <span
                        className={cn(
                          "w-7 shrink-0 text-center font-extrabold text-sm sm:text-base",
                          member.rank === 1 && "text-amber-500 font-black",
                          member.rank === 2 && "text-slate-500 dark:text-slate-300 font-black",
                          member.rank === 3 && "text-amber-700 font-black",
                          member.rank > 3 && "text-muted-foreground font-bold"
                        )}
                      >
                        #{member.rank}
                      </span>

                      <MemberAvatar
                        name={member.name}
                        avatarUrl={member.avatarUrl}
                        size="md"
                        className="w-9 h-9 shadow-inner"
                        fallbackClassName="bg-gradient-to-tr from-muted-foreground/20 to-muted font-bold text-xs text-foreground"
                      />

                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-bold text-sm sm:text-base text-foreground truncate">
                              {member.name}
                            </span>
                            {member.nickname && (
                              <span className="text-xs text-muted-foreground truncate hidden xs:inline sm:inline">
                                ({member.nickname})
                              </span>
                            )}
                            <Badge
                              variant="outline"
                              className={cn("text-[10px] px-1.5 py-0 h-4 font-normal shrink-0", tier.bgBadge)}
                            >
                              {t(`elo.tiers.${member.tier}` as any)}
                            </Badge>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="font-black text-base sm:text-lg text-foreground tabular-nums">
                              {member.sessionsPlayed}
                            </span>
                            {member.currentStreak >= 2 && (
                              <span className="text-xs font-bold px-1.5 py-0.5 rounded text-orange-700 bg-orange-100 dark:bg-orange-950/60 dark:text-orange-300">
                                🔥{member.currentStreak}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <div className="flex items-center gap-1.5 min-w-0 text-[11px] sm:text-xs">
                            <span className="whitespace-nowrap font-medium">
                              {member.sessionsPlayed}/{member.totalSessions} {t("participation.sessionsUnit")}
                            </span>
                            <span>•</span>
                            <span className="whitespace-nowrap font-medium text-foreground">
                              {member.attendanceRate}%
                            </span>
                            {member.longestStreak > 0 && (
                              <>
                                <span>•</span>
                                <span className="whitespace-nowrap text-amber-600 dark:text-amber-400">
                                  Max {member.longestStreak}
                                </span>
                              </>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            {member.recentForm.slice(-4).map((f, i) => renderFormBadge(f, i))}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* DETAILED MEMBER MODAL */}
      <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
        <DialogContent className="max-w-md max-h-[85vh] overflow-y-auto">
          {selectedMember && (
            <>
              <DialogHeader>
                <div className="flex items-center gap-3">
                  <MemberAvatar
                    name={selectedMember.name}
                    avatarUrl={selectedMember.avatarUrl}
                    size="lg"
                    className="shadow-sm"
                    fallbackClassName="bg-gradient-to-tr from-amber-400 to-orange-500 text-white font-extrabold text-lg"
                  />
                  <div>
                    <div className="flex items-center gap-2">
                      <DialogTitle className="text-lg font-bold">
                        {selectedMember.name}
                      </DialogTitle>
                      <Badge className={cn("text-xs font-semibold", TIER_CONFIG[selectedMember.tier]?.bgBadge)}>
                        {TIER_CONFIG[selectedMember.tier]?.icon} {t(`elo.tiers.${selectedMember.tier}` as any)}
                      </Badge>
                    </div>
                    {selectedMember.nickname && (
                      <DialogDescription className="text-xs">
                        {t("elo.nickname", { nickname: selectedMember.nickname })}
                      </DialogDescription>
                    )}
                  </div>
                </div>
              </DialogHeader>

              <div className="grid grid-cols-3 gap-2.5 my-3">
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/20 text-center">
                  <p className="text-xs text-muted-foreground">{t("elo.currentRank")}</p>
                  <p className="text-2xl font-black text-amber-600 dark:text-amber-400">
                    #{selectedMember.rank}
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-primary/10 border border-primary/20 text-center">
                  <p className="text-xs text-muted-foreground">{t("participation.sessionsPlayed")}</p>
                  <p className="text-2xl font-black text-primary">
                    {selectedMember.sessionsPlayed}
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-center">
                  <p className="text-xs text-muted-foreground">{t("participation.attendanceRate")}</p>
                  <p className="text-2xl font-black text-emerald-600 dark:text-emerald-400">
                    {selectedMember.attendanceRate}%
                  </p>
                </div>
              </div>

              <div className="space-y-2 text-sm bg-muted/40 p-3 rounded-xl border">
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">{t("participation.totalSessionsLabel")}</span>
                  <span className="font-bold">
                    {selectedMember.totalSessions} {t("participation.sessionsUnit")}
                  </span>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">{t("participation.currentStreak")}</span>
                  <span className="font-bold text-orange-600 dark:text-orange-400">
                    {t("participation.streakUnit", { count: selectedMember.currentStreak })}
                  </span>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">{t("participation.longestStreak")}</span>
                  <span className="font-bold">
                    {t("participation.streakUnit", { count: selectedMember.longestStreak })}
                  </span>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">{t("participation.recentForm5")}</span>
                  <div className="flex items-center gap-1">
                    {selectedMember.recentForm.length > 0 ? (
                      selectedMember.recentForm.map((f, i) => renderFormBadge(f, i))
                    ) : (
                      <span className="text-muted-foreground">{t("elo.noneYet")}</span>
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-2 mt-4">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <History className="h-4 w-4 text-primary" />
                  <span>{t("participation.historyTitle")}</span>
                </div>

                {selectedMember.history && selectedMember.history.length > 0 ? (
                  <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                    {[...selectedMember.history].reverse().map((h, idx) => {
                      const isPresent = h.status === "PRESENT";
                      return (
                        <div
                          key={idx}
                          className="flex items-center justify-between p-2.5 rounded-lg border bg-background/80 text-xs gap-2"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <Badge
                                variant={isPresent ? "default" : "secondary"}
                                className={cn(
                                  "text-[10px] font-bold px-1.5 py-0 h-4.5",
                                  isPresent && "bg-emerald-600 hover:bg-emerald-600 text-white"
                                )}
                              >
                                {isPresent ? t("participation.presentUpper") : t("participation.absentUpper")}
                              </Badge>
                              <span className="font-medium text-foreground truncate">
                                {h.venueName || (h.date ? new Date(h.date).toLocaleDateString(intlLocale) : t("common.match"))}
                              </span>
                            </div>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              {h.date ? new Date(h.date).toLocaleDateString(intlLocale) : t("common.match")}
                              {h.participantCount ? ` • ${t("participation.participantsCount", { count: h.participantCount })}` : ""}
                            </p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground text-center py-4">
                    {t("participation.noHistory")}
                  </p>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </PublicPageShell>
  );
};

export default PublicElo;
