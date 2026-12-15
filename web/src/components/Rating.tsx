import { useState, useEffect } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { Star, Trophy, ChevronsUpDown, Check, Loader2 } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { Share } from "@/pages/Pay";
import { db } from "@/lib/firebase";
import { doc, getDoc } from "firebase/firestore";
import { Switch } from "@/components/ui/switch";
import { useLanguage } from "@/contexts/LanguageContext";

interface RatingProps {
  sharesToRate: Share[];
  onRatingComplete: (ratings: any[]) => void;
  ratedByMemberId: string;
}

const removeDiacritics = (str: string) => {
  if (!str) return "";
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
};

interface Player {
  id: string;
  name: string;
}

interface Team {
  id: string;
  name: string;
  members: Player[];
}

export const Rating = ({
  sharesToRate,
  onRatingComplete,
  ratedByMemberId,
}: RatingProps) => {
  const { t } = useLanguage();
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);
  const [teams, setTeams] = useState<Team[]>([]);
  const [playerRatings, setPlayerRatings] = useState<{ [key: string]: string }>(
    {}
  );
  const [mvp, setMvp] = useState<string>("");
  const [allRatings, setAllRatings] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isMvpComboboxOpen, setIsMvpComboboxOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [skipRatings, setSkipRatings] = useState(false);

  const currentShare = sharesToRate[currentMatchIndex];

  useEffect(() => {
    const fetchTeamData = async () => {
      if (!currentShare) return;
      setIsLoading(true);
      try {
        const matchRef = doc(db, "matches", currentShare.matchId);
        const matchSnap = await getDoc(matchRef);
        if (matchSnap.exists()) {
          const matchData = matchSnap.data();
          if (matchData.isDeleted) {
            setIsLoading(false);
            return;
          }
          const teamsConfig = matchData.teamsConfig || [];
          const allMemberIds = teamsConfig.flatMap(
            (t: any) => t.members?.map((m: any) => m.id) || []
          );

          // Fetch all member names in one go
          const memberDocs = await Promise.all(
            allMemberIds.map((id: string) => getDoc(doc(db, "members", id)))
          );
          const memberMap = new Map(
            memberDocs.map((d) => [d.id, d.data()?.name || "Unknown"])
          );

          const populatedTeams = teamsConfig.map((teamConfig: any) => ({
            id: teamConfig.id,
            name: teamConfig.name,
            members: (teamConfig.members || [])
              .map((member: any) => ({
                id: member.id,
                name: memberMap.get(member.id),
              }))
              .filter(
                (m: Player) => m.name !== "Unknown" && m.id !== ratedByMemberId
              ),
          }));
          setTeams(populatedTeams);
        }
      } catch (error) {
        console.error("Error fetching team data:", error);
      } finally {
        setIsLoading(false);
      }
    };

    fetchTeamData();
  }, [currentShare]);

  const handleRatingChange = (memberId: string, score: string) => {
    // Allow empty string to clear, or validate numeric input
    // Members can only rate up to 5 points (admin can add remaining 5 points)
    if (
      score === "" ||
      (!isNaN(parseFloat(score)) &&
        parseFloat(score) >= 0 &&
        parseFloat(score) <= 5)
    ) {
      setPlayerRatings((prev) => ({ ...prev, [memberId]: score }));
    }
  };

  const handleNext = () => {
    const allPlayers = teams.flatMap((t) => t.members);
    const unratedPlayers = allPlayers.filter(
      (player) =>
        playerRatings[player.id] === undefined ||
        playerRatings[player.id].trim() === ""
    );

    if (!skipRatings && unratedPlayers.length > 0) {
      toast({
        title: t("rating.incompleteTitle"),
        description: t("rating.incompleteDesc"),
        variant: "destructive",
      });
      return;
    }

    if (!mvp) {
      toast({
        title: t("rating.noMvpTitle"),
        description: t("rating.noMvpDesc"),
        variant: "destructive",
      });
      return;
    }

    const currentRating = {
      matchId: currentShare.matchId,
      ratedByMemberId,
      playerRatings: skipRatings
        ? []
        : Object.entries(playerRatings).map(([memberId, score]) => ({
            memberId,
            score: parseFloat(score),
          })),
      mvpPlayerId: mvp,
    };

    const newAllRatings = [...allRatings, currentRating];
    setAllRatings(newAllRatings);

    // Reset for next match
    setPlayerRatings({});
    setMvp("");
    setTeams([]);
    setSkipRatings(false);

    if (currentMatchIndex < sharesToRate.length - 1) {
      setCurrentMatchIndex(currentMatchIndex + 1);
    } else {
      setIsSubmitting(true);
      onRatingComplete(newAllRatings);
    }
  };

  if (isLoading) {
    return <div>{t("common.loading")}</div>;
  }

  const allPlayers = teams.flatMap((t) => t.members);

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {t("rating.title", { current: currentMatchIndex + 1, total: sharesToRate.length })}
        </CardTitle>
        <CardDescription>{t("rating.matchDate", { date: currentShare.matchDate })}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {/* Vote cầu thủ ấn tượng */}
        <div className="space-y-2">
          <h3 className="font-semibold flex items-center">
            <Trophy className="w-4 h-4 mr-2" /> {t("rating.mvpTitle")}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t("rating.mvpHint")}
          </p>
          <Popover open={isMvpComboboxOpen} onOpenChange={setIsMvpComboboxOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                role="combobox"
                className="w-full justify-between"
              >
                {mvp
                  ? allPlayers.find((player) => player.id === mvp)?.name
                  : t("rating.mvpPlaceholder")}
                <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[--radix-popover-trigger-width] p-0">
              <Command
                filter={(value, search) => {
                  const normalizedValue = removeDiacritics(value.toLowerCase());
                  const normalizedSearch = removeDiacritics(
                    search.toLowerCase()
                  );
                  return normalizedValue.includes(normalizedSearch) ? 1 : 0;
                }}
              >
                <CommandInput placeholder={t("rating.searchPlayer")} />
                <CommandList>
                  <CommandEmpty>{t("rating.noPlayerFound")}</CommandEmpty>
                  <CommandGroup>
                    {allPlayers.map((player) => (
                      <CommandItem
                        key={player.id}
                        value={player.name}
                        onSelect={() => {
                          setMvp(player.id);
                          setIsMvpComboboxOpen(false);
                        }}
                        disabled={player.id === ratedByMemberId}
                      >
                        <Check
                          className={`mr-2 h-4 w-4 ${
                            mvp === player.id ? "opacity-100" : "opacity-0"
                          }`}
                        />
                        {player.name}
                        {player.id === ratedByMemberId && (
                          <span className="ml-2 text-[11px] text-muted-foreground">
                            {t("rating.cannotSelfSelect")}
                          </span>
                        )}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </CommandList>
              </Command>
            </PopoverContent>
          </Popover>
        </div>

        <div className="border-t border-dashed border-muted-foreground/30" />

        <div className="flex flex-col gap-3 p-3 rounded-lg bg-muted/50">
          <div className="text-sm text-muted-foreground">
            {t("rating.skipBoxDesc")}
          </div>
          <div className="flex items-center gap-2">
            <Switch
              id="skip-ratings"
              checked={skipRatings}
              onCheckedChange={setSkipRatings}
            />
            <Label htmlFor="skip-ratings">{t("rating.skipSwitchLabel")}</Label>
          </div>
        </div>
        {/* Player Ratings */}
        {!skipRatings && (
          <div className="space-y-4">
            <h3 className="font-semibold flex items-center">
              <Star className="w-4 h-4 mr-2" /> {t("rating.ratePlayersTitle")}
            </h3>
            <p className="text-xs text-muted-foreground">
              {t("rating.ratePlayersHint")}
            </p>
            {teams.map((team) => (
              <div key={team.id}>
                <h4 className="font-medium text-sm text-muted-foreground mb-2">
                  {team.name}
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {team.members.map((member) => (
                    <div
                      key={member.id}
                      className="flex items-center justify-between"
                    >
                      <Label htmlFor={`rating-${member.id}`}>
                        {member.name}
                      </Label>
                      <Input
                        id={`rating-${member.id}`}
                        type="number"
                        min="0"
                        max="5"
                        step="0.5"
                        value={playerRatings[member.id] || ""}
                        onChange={(e) =>
                          handleRatingChange(member.id, e.target.value)
                        }
                        className="w-[80px]"
                        placeholder={t("rating.scorePlaceholder")}
                        disabled={skipRatings}
                      />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        <Button onClick={handleNext} className="w-full" disabled={isSubmitting}>
          {isSubmitting ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : currentMatchIndex < sharesToRate.length - 1 ? (
            t("rating.nextBtn")
          ) : (
            t("rating.submitBtn")
          )}
        </Button>
      </CardContent>
    </Card>
  );
};
