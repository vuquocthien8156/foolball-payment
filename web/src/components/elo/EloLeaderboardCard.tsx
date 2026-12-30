import React, { useState, useEffect, useMemo } from "react";
import { Link } from "react-router-dom";
import { doc, onSnapshot, collection, query, where, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useGroup, useGroupPath } from "@/contexts/GroupContext";
import { hasFeature } from "@/lib/features";
import { MemberAvatar } from "@/components/MemberAvatar";
import { AnimatedNumber } from "@/components/AnimatedNumber";
import {
  MemberEloStats,
  GroupEloSnapshot,
  MemberParticipationStats,
  GroupParticipationSnapshot,
  computeParticipationSnapshot,
  TIER_CONFIG,
  EloHistoryEntry
} from "@/lib/elo";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import {
  Trophy,
  Medal,
  Flame,
  Search,
  TrendingUp,
  TrendingDown,
  Minus,
  Sparkles,
  ChevronRight,
  Shield,
  History,
  Calendar,
  Users,
  Award
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useLanguage } from "@/contexts/LanguageContext";

interface EloLeaderboardCardProps {
  maxDisplay?: number;
  showFullLink?: boolean;
  className?: string;
}

export const EloLeaderboardCard: React.FC<EloLeaderboardCardProps> = (props) => {
  const { groupId, group } = useGroup();
  if (hasFeature(groupId, group, "participationLeaderboard")) {
    return <ParticipationLeaderboardCard {...props} />;
  }
  return <FootballEloLeaderboardCard {...props} />;
};

const FootballEloLeaderboardCard: React.FC<EloLeaderboardCardProps> = ({
  maxDisplay = 10,
  showFullLink = true,
  className
}) => {
  const { groupId, group } = useGroup();
  const groupPath = useGroupPath();
  const { t, intlLocale } = useLanguage();
  const [snapshot, setSnapshot] = useState<GroupEloSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedMember, setSelectedMember] = useState<MemberEloStats | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);

  // Subscribe to snapshot from groups/{groupId}/stats/elo (with instant localStorage cache)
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
          // Fallback: try reading member collection directly
          loadFromMembersCollection();
        }
      },
      (error) => {
        console.warn("Snapshot subscription notice:", error.message);
        loadFromMembersCollection();
      }
    );

    const loadFromMembersCollection = async () => {
      try {
        const snap = await getDocs(
          query(collection(db, "members"), where("groupId", "==", groupId))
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
              history: data.eloHistory || []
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
          rankings: membersList
        });
      } catch (err) {
        console.error("Error loading members for Elo:", err);
      } finally {
        setLoading(false);
      }
    };

    return () => unsubscribe();
  }, [groupId]);

  const rankings = useMemo(() => snapshot?.rankings || [], [snapshot]);

  const filteredRankings = useMemo(() => {
    if (!searchQuery.trim()) return rankings;
    const q = searchQuery.toLowerCase().trim();
    return rankings.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.nickname && m.nickname.toLowerCase().includes(q))
    );
  }, [rankings, searchQuery]);

  const top3 = useMemo(() => rankings.slice(0, 3), [rankings]);
  const restRankings = useMemo(() => {
    if (searchQuery.trim()) return filteredRankings;
    return rankings.slice(3, maxDisplay);
  }, [rankings, filteredRankings, searchQuery, maxDisplay]);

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
          !isW && !isD && "bg-rose-500 text-white"
        )}
      >
        {isW ? "W" : isD ? "D" : "L"}
      </span>
    );
  };

  return (
    <>
      <Card className={cn("shadow-card overflow-hidden border-border/60", className)}>
        {/* Banner Header with Gradient */}
        <div className="bg-gradient-to-r from-amber-600 via-orange-500 to-yellow-500 p-4 sm:p-5 text-white">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
              <div className="shrink-0 p-2.5 bg-white/20 backdrop-blur-md rounded-xl shadow-inner flex items-center justify-center">
                <Trophy className="h-6 w-6 text-yellow-200" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h2 className="text-lg sm:text-xl font-bold tracking-tight leading-tight">
                    {t("elo.title")}
                  </h2>
                  <Badge
                    variant="secondary"
                    className="shrink-0 whitespace-nowrap rounded-full bg-white/25 hover:bg-white/30 text-white border-none px-2.5 py-0.5 text-[11px] font-medium leading-none"
                  >
                    {t("elo.allActive")}
                  </Badge>
                </div>
                <p className="text-xs text-white/90 mt-1 leading-snug">
                  {t("elo.subtitle")}
                </p>
              </div>
            </div>

            {showFullLink && (
              <Button
                asChild
                variant="secondary"
                size="sm"
                className="shrink-0 whitespace-nowrap bg-white/95 hover:bg-white text-orange-950 font-semibold shadow-sm w-fit self-end sm:self-center"
              >
                <Link to={groupPath("public/elo")}>
                  <span>{t("elo.viewFullBtn")}</span>
                  <ChevronRight className="ml-1 h-4 w-4" />
                </Link>
              </Button>
            )}
          </div>
        </div>

        <CardContent className="p-4 sm:p-5 space-y-6">
          {loading ? (
            <div className="py-12 text-center text-muted-foreground space-y-2">
              <div className="inline-block animate-spin">
                <Sparkles className="h-6 w-6 text-amber-500" />
              </div>
              <p className="text-sm">{t("elo.loading")}</p>
            </div>
          ) : rankings.length === 0 ? (
            <div className="py-8 text-center text-muted-foreground">
              <Shield className="h-8 w-8 mx-auto mb-2 opacity-40" />
              <p className="text-sm">{t("elo.empty")}</p>
            </div>
          ) : (
            <>
              {/* TOP 3 PODIUM (Visible when no search active) */}
              {!searchQuery.trim() && top3.length > 0 && (
                <div className="pt-2 pb-4">
                  <div className="grid grid-cols-3 gap-2 sm:gap-4 items-end max-w-2xl mx-auto">
                    {/* #2 SILVER (Left) */}
                    {top3[1] && (
                      <div
                        onClick={() => handleOpenMember(top3[1])}
                        style={{ animationDelay: "120ms" }}
                        className="foil-card animate-fade-up group relative cursor-pointer flex flex-col items-center p-2 sm:p-4 rounded-2xl bg-gradient-to-b from-slate-100 to-slate-200/80 dark:from-slate-800/60 dark:to-slate-900/60 border border-slate-300/80 dark:border-slate-700 hover:shadow-md hover:scale-[1.02] active:scale-[0.98] transition-all"
                      >
                        <div className="absolute -top-3.5 flex items-center justify-center w-7 h-7 rounded-full bg-slate-300 dark:bg-slate-700 text-slate-800 dark:text-slate-100 font-extrabold text-xs shadow-sm border-2 border-background">
                          2
                        </div>
                        <MemberAvatar
                          name={top3[1].name}
                          avatarUrl={top3[1].avatarUrl}
                          size="lg"
                          className="w-12 h-12 sm:w-14 sm:h-14 shadow-inner mb-2 group-hover:ring-2 group-hover:ring-slate-400 transition-all"
                          fallbackClassName="bg-gradient-to-tr from-slate-400 to-slate-200 text-slate-900 font-black text-base sm:text-lg"
                        />
                        <div className="min-h-[2.75rem] sm:min-h-[3rem] flex flex-col items-center justify-center w-full px-0.5">
                          <p className="font-bold text-xs sm:text-sm text-foreground text-center break-words leading-tight max-w-full">
                            {top3[1].name}
                          </p>
                          {top3[1].nickname && (
                            <p className="text-[10px] text-muted-foreground text-center break-words leading-tight">
                              ({top3[1].nickname})
                            </p>
                          )}
                        </div>
                        <div className="mt-1 text-center">
                          <span className="inline-block px-2 py-0.5 rounded-full bg-slate-900 text-white dark:bg-white dark:text-slate-900 font-black text-xs sm:text-sm tabular-nums">
                            <AnimatedNumber value={top3[1].elo} />
                          </span>
                        </div>
                        <p className="text-[10px] text-muted-foreground mt-1 font-medium">
                          {top3[1].winRate}% WR ({top3[1].wins}{t("elo.winShort")})
                        </p>
                      </div>
                    )}

                    {/* #1 GOLD (Center, Elevated) */}
                    {top3[0] && (
                      <div
                        onClick={() => handleOpenMember(top3[0])}
                        style={{ animationDelay: "40ms" }}
                        className="foil-card animate-fade-up group relative cursor-pointer flex flex-col items-center p-2.5 sm:p-5 rounded-2xl bg-gradient-to-b from-amber-50 via-yellow-100/90 to-amber-200/90 dark:from-amber-950/40 dark:via-yellow-950/30 dark:to-amber-900/40 border-2 border-amber-400 dark:border-amber-500 shadow-md hover:shadow-lg hover:scale-[1.03] active:scale-[0.98] transition-all -translate-y-2 z-10"
                      >
                        <div className="absolute -top-4 flex items-center justify-center w-8 h-8 rounded-full bg-gradient-to-tr from-amber-500 to-yellow-400 text-amber-950 font-black text-sm shadow-md border-2 border-background">
                          👑
                        </div>
                        <MemberAvatar
                          name={top3[0].name}
                          avatarUrl={top3[0].avatarUrl}
                          size="xl"
                          className="w-14 h-14 sm:w-16 sm:h-16 shadow-md ring-4 ring-amber-300/60 mb-2 group-hover:ring-amber-400 transition-all"
                          fallbackClassName="bg-gradient-to-tr from-amber-400 via-yellow-300 to-orange-400 text-amber-950 font-black text-lg sm:text-xl"
                        />
                        <Badge className="bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/40 text-[10px] font-semibold py-0 px-1.5 mb-1">
                          {t("elo.champion")}
                        </Badge>
                        <div className="min-h-[2.75rem] sm:min-h-[3rem] flex flex-col items-center justify-center w-full px-0.5">
                          <p className="font-extrabold text-xs sm:text-base text-foreground text-center break-words leading-tight max-w-full">
                            {top3[0].name}
                          </p>
                          {top3[0].nickname && (
                            <p className="text-[10px] text-muted-foreground text-center break-words leading-tight">
                              ({top3[0].nickname})
                            </p>
                          )}
                        </div>
                        <div className="mt-1 text-center">
                          <span className="inline-block px-2.5 py-0.5 rounded-full bg-amber-600 text-white font-black text-sm sm:text-base shadow-xs tabular-nums">
                            <AnimatedNumber value={top3[0].elo} />
                          </span>
                        </div>
                        <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-400 mt-1">
                          {top3[0].winRate}% WR ({top3[0].wins}{t("elo.winShort")})
                        </p>
                      </div>
                    )}

                    {/* #3 BRONZE (Right) */}
                    {top3[2] && (
                      <div
                        onClick={() => handleOpenMember(top3[2])}
                        style={{ animationDelay: "180ms" }}
                        className="foil-card animate-fade-up group relative cursor-pointer flex flex-col items-center p-2 sm:p-4 rounded-2xl bg-gradient-to-b from-orange-50 to-amber-100/70 dark:from-orange-950/30 dark:to-amber-950/30 border border-orange-300/80 dark:border-orange-800 hover:shadow-md hover:scale-[1.02] active:scale-[0.98] transition-all"
                      >
                        <div className="absolute -top-3.5 flex items-center justify-center w-7 h-7 rounded-full bg-orange-300 dark:bg-orange-800 text-orange-950 dark:text-orange-100 font-extrabold text-xs shadow-sm border-2 border-background">
                          3
                        </div>
                        <MemberAvatar
                          name={top3[2].name}
                          avatarUrl={top3[2].avatarUrl}
                          size="lg"
                          className="w-12 h-12 sm:w-14 sm:h-14 shadow-inner mb-2 group-hover:ring-2 group-hover:ring-orange-400 transition-all"
                          fallbackClassName="bg-gradient-to-tr from-orange-400 to-amber-300 text-orange-950 font-black text-base sm:text-lg"
                        />
                        <div className="min-h-[2.75rem] sm:min-h-[3rem] flex flex-col items-center justify-center w-full px-0.5">
                          <p className="font-bold text-xs sm:text-sm text-foreground text-center break-words leading-tight max-w-full">
                            {top3[2].name}
                          </p>
                          {top3[2].nickname && (
                            <p className="text-[10px] text-muted-foreground text-center break-words leading-tight">
                              ({top3[2].nickname})
                            </p>
                          )}
                        </div>
                        <div className="mt-1 text-center">
                          <span className="inline-block px-2 py-0.5 rounded-full bg-orange-700 text-white font-black text-xs sm:text-sm tabular-nums">
                            <AnimatedNumber value={top3[2].elo} />
                          </span>
                        </div>
                        <p className="text-[10px] text-muted-foreground mt-1 font-medium">
                          {top3[2].winRate}% WR ({top3[2].wins}{t("elo.winShort")})
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* SEARCH BAR */}
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={t("elo.searchPlaceholder")}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9 h-9 text-sm bg-muted/30"
                />
              </div>

              {/* LEADERBOARD LIST / TABLE */}
              <div className="space-y-1.5 divide-y divide-border/40">
                {(searchQuery.trim() ? filteredRankings : restRankings).map((member, idx) => {
                  const tier = TIER_CONFIG[member.tier] || TIER_CONFIG.silver;
                  return (
                    <div
                      key={member.memberId}
                      onClick={() => handleOpenMember(member)}
                      style={{ animationDelay: `${Math.min(idx, 10) * 40}ms` }}
                      className="animate-fade-up py-2 px-2 rounded-xl flex items-center gap-3 hover:bg-muted/50 active:scale-[0.99] cursor-pointer transition-all"
                    >
                      {/* Left: Fixed Rank */}
                      <span
                        className={cn(
                          "w-6 shrink-0 text-center font-bold text-sm",
                          member.rank === 1 && "text-amber-500 font-extrabold",
                          member.rank === 2 && "text-slate-500 dark:text-slate-300 font-extrabold",
                          member.rank === 3 && "text-amber-700 font-extrabold",
                          member.rank > 3 && "text-muted-foreground"
                        )}
                      >
                        #{member.rank}
                      </span>

                      {/* Middle & Full Width: 2 Balanced Rows */}
                      <div className="flex-1 min-w-0 space-y-1">
                        {/* Row 1: Name, Nickname & Tier on left | Elo score & Delta on right */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-semibold text-sm text-foreground truncate">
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
                                tier.bgBadge
                              )}
                            >
                              {t(`elo.tiers.${member.tier}` as any)}
                            </Badge>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <span className="font-extrabold text-sm sm:text-base text-foreground">
                              {member.elo}
                            </span>
                            {member.lastDelta !== undefined && member.lastDelta !== 0 && (
                              <span
                                className={cn(
                                  "text-[10px] font-bold px-1 rounded",
                                  member.lastDelta > 0
                                    ? "text-emerald-600 bg-emerald-50 dark:bg-emerald-950/40"
                                    : "text-rose-600 bg-rose-50 dark:bg-rose-950/40"
                                )}
                              >
                                {member.lastDelta > 0 ? `+${member.lastDelta}` : member.lastDelta}
                              </span>
                            )}
                            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/40 ml-0.5" />
                          </div>
                        </div>

                        {/* Row 2: Match stats on left | Recent Form badges on right */}
                        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                          <div className="flex items-center gap-1.5 min-w-0 text-[11px] sm:text-xs">
                            <span className="whitespace-nowrap font-medium">{member.matchesPlayed} {t("common.matches")}</span>
                            <span>•</span>
                            <span className="whitespace-nowrap text-emerald-600 dark:text-emerald-400 font-semibold">
                              {member.wins}{t("elo.winShort")}
                            </span>
                            <span className="whitespace-nowrap">{member.draws}{t("elo.drawShort")}</span>
                            <span className="whitespace-nowrap text-rose-500">{member.losses}{t("elo.lossShort")}</span>
                            <span>•</span>
                            <span className="whitespace-nowrap font-medium text-foreground">
                              {member.winRate}% WR
                            </span>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            {member.recentForm.slice(-3).map((f, i) =>
                              renderFormBadge(f, i)
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Footer View More */}
              {showFullLink && rankings.length > maxDisplay && !searchQuery.trim() && (
                <div className="pt-2 text-center border-t">
                  <Button asChild variant="ghost" size="sm" className="w-full text-xs font-semibold text-primary">
                    <Link to={groupPath("public/elo")}>
                      {t("elo.viewAllMembers", { count: rankings.length })}
                      <ChevronRight className="ml-1 h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* DETAILED PLAYER ELO MODAL */}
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
                          TIER_CONFIG[selectedMember.tier]?.bgBadge
                        )}
                      >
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
                  <span className="text-muted-foreground">{t("elo.totalMatches")}</span>
                  <span className="font-bold">{selectedMember.matchesPlayed} {t("common.matches")}</span>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">{t("elo.detailedResults")}</span>
                  <div className="flex items-center gap-2 font-medium">
                    <span className="text-emerald-600">{selectedMember.wins} {t("elo.winLabel")}</span>
                    <span>•</span>
                    <span className="text-amber-600">{selectedMember.draws} {t("elo.drawLabel")}</span>
                    <span>•</span>
                    <span className="text-rose-600">{selectedMember.losses} {t("elo.lossLabel")}</span>
                  </div>
                </div>
                <div className="flex justify-between items-center text-xs">
                  <span className="text-muted-foreground">{t("elo.recentForm5")}</span>
                  <div className="flex items-center gap-1">
                    {selectedMember.recentForm.length > 0 ? (
                      selectedMember.recentForm.map((f, i) => renderFormBadge(f, i))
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
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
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
                                variant={isWin ? "default" : isDraw || isDecay ? "secondary" : "destructive"}
                                className={cn(
                                  "text-[10px] font-bold px-1.5 py-0 h-4.5",
                                  isWin && "bg-emerald-600 hover:bg-emerald-600 text-white",
                                  isDraw && "bg-amber-500 hover:bg-amber-500 text-white",
                                  isDecay && "bg-slate-500 hover:bg-slate-500 text-white",
                                  !isWin && !isDraw && !isDecay && "bg-rose-600 hover:bg-rose-600 text-white"
                                )}
                              >
                                {isWin ? t("elo.winUpper") : isDraw ? t("elo.drawUpper") : isDecay ? "DECAY" : t("elo.lossUpper")}
                              </Badge>
                              <span className="font-medium text-foreground truncate">
                                {isDecay ? h.teamName : `${h.teamName} vs ${h.opponentName}`}
                              </span>
                            </div>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              {h.date ? new Date(h.date).toLocaleDateString(intlLocale) : t("common.match")}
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
                                  : "text-muted-foreground"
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
    </>
  );
};

const ParticipationLeaderboardCard: React.FC<EloLeaderboardCardProps> = ({
  maxDisplay = 10,
  showFullLink = true,
  className,
}) => {
  const { groupId } = useGroup();
  const groupPath = useGroupPath();
  const { t, intlLocale } = useLanguage();
  const [snapshot, setSnapshot] = useState<GroupParticipationSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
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

  const rankings = useMemo(() => snapshot?.rankings || [], [snapshot]);
  const activeRankings = useMemo(
    () => rankings.filter((m) => m.sessionsPlayed > 0),
    [rankings]
  );

  const filteredRankings = useMemo(() => {
    if (!searchQuery.trim()) return activeRankings;
    const q = searchQuery.toLowerCase().trim();
    return rankings.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.nickname && m.nickname.toLowerCase().includes(q))
    );
  }, [rankings, activeRankings, searchQuery]);

  const top3 = useMemo(() => activeRankings.slice(0, 3), [activeRankings]);
  const restRankings = useMemo(() => {
    if (searchQuery.trim()) return filteredRankings;
    return activeRankings.slice(3, maxDisplay);
  }, [activeRankings, filteredRankings, searchQuery, maxDisplay]);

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
    <>
      <Card className={cn("shadow-card overflow-hidden border-border/60", className)}>
        {/* Banner Header with Gradient */}
        <div className="bg-gradient-to-r from-amber-600 via-orange-500 to-yellow-500 p-4 sm:p-5 text-white">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start sm:items-center gap-3 min-w-0 flex-1">
              <div className="shrink-0 p-2.5 bg-white/20 backdrop-blur-md rounded-xl shadow-inner flex items-center justify-center">
                <Trophy className="h-6 w-6 text-yellow-200" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h2 className="text-lg sm:text-xl font-bold tracking-tight leading-tight">
                    {t("participation.title")}
                  </h2>
                  <Badge
                    variant="secondary"
                    className="shrink-0 whitespace-nowrap rounded-full bg-white/25 hover:bg-white/30 text-white border-none px-2.5 py-0.5 text-[11px] font-medium leading-none"
                  >
                    {t("elo.allActive")}
                  </Badge>
                </div>
                <p className="text-xs text-white/90 mt-1 leading-snug">
                  {t("participation.subtitle")}
                </p>
              </div>
            </div>

            {showFullLink && (
              <Button
                asChild
                variant="secondary"
                size="sm"
                className="shrink-0 whitespace-nowrap bg-white/95 hover:bg-white text-orange-950 font-semibold shadow-sm w-fit self-end sm:self-center"
              >
                <Link to={groupPath("public/elo")}>
                  <span>{t("elo.viewFullBtn")}</span>
                  <ChevronRight className="ml-1 h-4 w-4" />
                </Link>
              </Button>
            )}
          </div>
        </div>

        <CardContent className="p-4 sm:p-5 space-y-6">
          {loading ? (
            <div className="py-12 text-center text-muted-foreground space-y-2">
              <div className="inline-block animate-spin">
                <Sparkles className="h-6 w-6 text-amber-500" />
              </div>
              <p className="text-sm">{t("participation.loading")}</p>
            </div>
          ) : activeRankings.length === 0 ? (
            <div className="py-8 text-center text-muted-foreground">
              <Shield className="h-8 w-8 mx-auto mb-2 opacity-40" />
              <p className="text-sm">{t("participation.empty")}</p>
            </div>
          ) : (
            <>
              {/* TOP 3 PODIUM (Same effects as Football ELO) */}
              {!searchQuery.trim() && top3.length > 0 && (
                <div className="pt-2 pb-4">
                  <div className="grid grid-cols-3 gap-2 sm:gap-4 items-end max-w-2xl mx-auto">
                    {/* #2 SILVER (Left) */}
                    {top3[1] && (
                      <div
                        onClick={() => handleOpenMember(top3[1])}
                        style={{ animationDelay: "120ms" }}
                        className="foil-card animate-fade-up group relative cursor-pointer flex flex-col items-center p-2 sm:p-4 rounded-2xl bg-gradient-to-b from-slate-100 to-slate-200/80 dark:from-slate-800/60 dark:to-slate-900/60 border border-slate-300/80 dark:border-slate-700 hover:shadow-md hover:scale-[1.02] active:scale-[0.98] transition-all"
                      >
                        <div className="absolute -top-3.5 flex items-center justify-center w-7 h-7 rounded-full bg-slate-300 dark:bg-slate-700 text-slate-800 dark:text-slate-100 font-extrabold text-xs shadow-sm border-2 border-background">
                          2
                        </div>
                        <MemberAvatar
                          name={top3[1].name}
                          avatarUrl={top3[1].avatarUrl}
                          size="lg"
                          className="w-12 h-12 sm:w-14 sm:h-14 shadow-inner mb-2 group-hover:ring-2 group-hover:ring-slate-400 transition-all"
                          fallbackClassName="bg-gradient-to-tr from-slate-400 to-slate-200 text-slate-900 font-black text-base sm:text-lg"
                        />
                        <div className="min-h-[2.75rem] sm:min-h-[3rem] flex flex-col items-center justify-center w-full px-0.5">
                          <p className="font-bold text-xs sm:text-sm text-foreground text-center break-words leading-tight max-w-full">
                            {top3[1].name}
                          </p>
                          {top3[1].nickname && (
                            <p className="text-[10px] text-muted-foreground text-center break-words leading-tight">
                              ({top3[1].nickname})
                            </p>
                          )}
                        </div>
                        <div className="mt-1 text-center">
                          <span className="inline-block px-2 py-0.5 rounded-full bg-slate-900 text-white dark:bg-white dark:text-slate-900 font-black text-xs sm:text-sm tabular-nums">
                            <AnimatedNumber value={top3[1].sessionsPlayed} />
                          </span>
                        </div>
                        <p className="text-[10px] text-muted-foreground mt-1 font-medium">
                          {top3[1].attendanceRate}% ({top3[1].sessionsPlayed}/{top3[1].totalSessions})
                        </p>
                      </div>
                    )}

                    {/* #1 GOLD (Center, Elevated) */}
                    {top3[0] && (
                      <div
                        onClick={() => handleOpenMember(top3[0])}
                        style={{ animationDelay: "40ms" }}
                        className="foil-card animate-fade-up group relative cursor-pointer flex flex-col items-center p-2.5 sm:p-5 rounded-2xl bg-gradient-to-b from-amber-50 via-yellow-100/90 to-amber-200/90 dark:from-amber-950/40 dark:via-yellow-950/30 dark:to-amber-900/40 border-2 border-amber-400 dark:border-amber-500 shadow-md hover:shadow-lg hover:scale-[1.03] active:scale-[0.98] transition-all -translate-y-2 z-10"
                      >
                        <div className="absolute -top-4 flex items-center justify-center w-8 h-8 rounded-full bg-gradient-to-tr from-amber-500 to-yellow-400 text-amber-950 font-black text-sm shadow-md border-2 border-background">
                          👑
                        </div>
                        <MemberAvatar
                          name={top3[0].name}
                          avatarUrl={top3[0].avatarUrl}
                          size="xl"
                          className="w-14 h-14 sm:w-16 sm:h-16 shadow-md ring-4 ring-amber-300/60 mb-2 group-hover:ring-amber-400 transition-all"
                          fallbackClassName="bg-gradient-to-tr from-amber-400 via-yellow-300 to-orange-400 text-amber-950 font-black text-lg sm:text-xl"
                        />
                        <Badge className="bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-500/40 text-[10px] font-semibold py-0 px-1.5 mb-1">
                          {t("participation.champion")}
                        </Badge>
                        <div className="min-h-[2.75rem] sm:min-h-[3rem] flex flex-col items-center justify-center w-full px-0.5">
                          <p className="font-extrabold text-xs sm:text-base text-foreground text-center break-words leading-tight max-w-full">
                            {top3[0].name}
                          </p>
                          {top3[0].nickname && (
                            <p className="text-[10px] text-muted-foreground text-center break-words leading-tight">
                              ({top3[0].nickname})
                            </p>
                          )}
                        </div>
                        <div className="mt-1 text-center">
                          <span className="inline-block px-2.5 py-0.5 rounded-full bg-amber-600 text-white font-black text-sm sm:text-base shadow-xs tabular-nums">
                            <AnimatedNumber value={top3[0].sessionsPlayed} />
                          </span>
                        </div>
                        <p className="text-[11px] font-semibold text-amber-800 dark:text-amber-400 mt-1">
                          {top3[0].attendanceRate}% ({top3[0].sessionsPlayed}/{top3[0].totalSessions})
                        </p>
                      </div>
                    )}

                    {/* #3 BRONZE (Right) */}
                    {top3[2] && (
                      <div
                        onClick={() => handleOpenMember(top3[2])}
                        style={{ animationDelay: "180ms" }}
                        className="foil-card animate-fade-up group relative cursor-pointer flex flex-col items-center p-2 sm:p-4 rounded-2xl bg-gradient-to-b from-orange-50 to-amber-100/70 dark:from-orange-950/30 dark:to-amber-950/30 border border-orange-300/80 dark:border-orange-800 hover:shadow-md hover:scale-[1.02] active:scale-[0.98] transition-all"
                      >
                        <div className="absolute -top-3.5 flex items-center justify-center w-7 h-7 rounded-full bg-orange-300 dark:bg-orange-800 text-orange-950 dark:text-orange-100 font-extrabold text-xs shadow-sm border-2 border-background">
                          3
                        </div>
                        <MemberAvatar
                          name={top3[2].name}
                          avatarUrl={top3[2].avatarUrl}
                          size="lg"
                          className="w-12 h-12 sm:w-14 sm:h-14 shadow-inner mb-2 group-hover:ring-2 group-hover:ring-orange-400 transition-all"
                          fallbackClassName="bg-gradient-to-tr from-orange-400 to-amber-300 text-orange-950 font-black text-base sm:text-lg"
                        />
                        <div className="min-h-[2.75rem] sm:min-h-[3rem] flex flex-col items-center justify-center w-full px-0.5">
                          <p className="font-bold text-xs sm:text-sm text-foreground text-center break-words leading-tight max-w-full">
                            {top3[2].name}
                          </p>
                          {top3[2].nickname && (
                            <p className="text-[10px] text-muted-foreground text-center break-words leading-tight">
                              ({top3[2].nickname})
                            </p>
                          )}
                        </div>
                        <div className="mt-1 text-center">
                          <span className="inline-block px-2 py-0.5 rounded-full bg-orange-700 text-white font-black text-xs sm:text-sm tabular-nums">
                            <AnimatedNumber value={top3[2].sessionsPlayed} />
                          </span>
                        </div>
                        <p className="text-[10px] text-muted-foreground mt-1 font-medium">
                          {top3[2].attendanceRate}% ({top3[2].sessionsPlayed}/{top3[2].totalSessions})
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* SEARCH BAR */}
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder={t("elo.searchPlaceholder")}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="pl-9 h-9 text-sm bg-muted/30"
                />
              </div>

              {/* LEADERBOARD LIST */}
              <div className="space-y-1.5 divide-y divide-border/40">
                {(searchQuery.trim() ? filteredRankings : restRankings).map((member, idx) => {
                  const tier = TIER_CONFIG[member.tier] || TIER_CONFIG.silver;
                  return (
                    <div
                      key={member.memberId}
                      onClick={() => handleOpenMember(member)}
                      style={{ animationDelay: `${Math.min(idx, 10) * 40}ms` }}
                      className="animate-fade-up py-2 px-2 rounded-xl flex items-center gap-3 hover:bg-muted/50 active:scale-[0.99] cursor-pointer transition-all"
                    >
                      <span
                        className={cn(
                          "w-6 shrink-0 text-center font-bold text-sm",
                          member.rank === 1 && "text-amber-500 font-extrabold",
                          member.rank === 2 && "text-slate-500 dark:text-slate-300 font-extrabold",
                          member.rank === 3 && "text-amber-700 font-extrabold",
                          member.rank > 3 && "text-muted-foreground"
                        )}
                      >
                        #{member.rank}
                      </span>

                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-semibold text-sm text-foreground truncate">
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
                                tier.bgBadge
                              )}
                            >
                              {t(`elo.tiers.${member.tier}` as any)}
                            </Badge>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <span className="font-extrabold text-sm sm:text-base text-foreground tabular-nums">
                              {member.sessionsPlayed}
                            </span>
                            {member.currentStreak >= 2 && (
                              <span className="text-[10px] font-bold px-1 rounded text-orange-700 bg-orange-50 dark:bg-orange-950/40 dark:text-orange-300">
                                🔥{member.currentStreak}
                              </span>
                            )}
                            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/40 ml-0.5" />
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
                            {member.recentForm.slice(-3).map((f, i) => renderFormBadge(f, i))}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Footer View More */}
              {showFullLink && activeRankings.length > maxDisplay && !searchQuery.trim() && (
                <div className="pt-2 text-center border-t">
                  <Button asChild variant="ghost" size="sm" className="w-full text-xs font-semibold text-primary">
                    <Link to={groupPath("public/elo")}>
                      {t("participation.viewAllMembers", { count: activeRankings.length })}
                      <ChevronRight className="ml-1 h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {/* DETAILED PARTICIPATION MODAL */}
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
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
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
    </>
  );
};

