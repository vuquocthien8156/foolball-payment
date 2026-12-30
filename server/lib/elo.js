// Elo Rating Engine for Football Group

const BASE_ELO = 1000;
const K_FACTOR = 32;
const DECAY_GRACE_MATCHES = 1;
const DECAY_PER_MISSED_MATCH = 5;
const DECAY_FLOOR = 900;
const RECENCY_RECENT_WINDOW = 5;
const MIN_GAMES_FOR_FULL_CONFIDENCE = 5;

/**
 * Compute recency-weighted K-factor based on chronological match position.
 * Latest matches carry higher weight so Elo better reflects current form.
 */
function getRecencyKFactor(matchIndex, totalMatches, baseK = K_FACTOR) {
  if (totalMatches <= 0) return baseK;
  const fromEnd = totalMatches - 1 - matchIndex;
  if (fromEnd < RECENCY_RECENT_WINDOW) return Math.round(baseK * 1.25);
  if (fromEnd < RECENCY_RECENT_WINDOW * 2) return baseK;
  return Math.round(baseK * 0.75);
}

/**
 * Calculate inactivity Elo decay for a player who missed consecutive matches.
 */
function calculateInactivityDecay(currentElo, missedStreak, {
  graceMatches = DECAY_GRACE_MATCHES,
  perMissedMatch = DECAY_PER_MISSED_MATCH,
  floor = DECAY_FLOOR,
} = {}) {
  if (missedStreak <= graceMatches) return 0;
  if (currentElo <= floor) return 0;
  return Math.min(perMissedMatch, currentElo - floor);
}

/**
 * Calculate Elo Delta for two teams based on average Elo ratings.
 * @param {number} avgEloA - Average Elo of Team A
 * @param {number} avgEloB - Average Elo of Team B
 * @param {number} scoreA - 1 for Team A win, 0.5 for Draw, 0 for Team B win
 * @param {number} k - K factor (default 32)
 */
function calculateEloDelta(avgEloA, avgEloB, scoreA, k = K_FACTOR) {
  const expectedA = 1 / (1 + Math.pow(10, (avgEloB - avgEloA) / 400));
  const expectedB = 1 - expectedA;
  const deltaA = Math.round(k * (scoreA - expectedA));
  const deltaB = Math.round(k * ((1 - scoreA) - expectedB));
  return { deltaA, deltaB, expectedA, expectedB };
}

/**
 * Determine Elo Tier from Elo rating.
 * @param {number} elo
 * @returns {'master' | 'diamond' | 'gold' | 'silver'}
 */
function getEloTier(elo) {
  if (elo >= 1100) return "master";
  if (elo >= 1050) return "diamond";
  if (elo >= 1000) return "gold";
  return "silver";
}

/**
 * Compute group Elo ratings from chronological match history.
 * @param {Array} members - List of member objects { id, name, nickname, inactive }
 * @param {Array} matches - Chronological list of matches { id, date, teamsConfig, status, isDeleted, ... }
 * @param {Function} [getShares] - Optional async function to fetch shares for a match if team.members is empty: async (matchId) => [{ memberId, teamId, amount }]
 * @returns {Promise<{ rankings: Array, allStats: Map<string, object>, totalMatches: number }>}
 */
async function computeGroupElo(members, matches, getShares) {
  // Sort matches chronologically ascending
  const sortedMatches = [...matches].sort((a, b) => {
    const da = a.date?._seconds || (a.date ? new Date(a.date).getTime() / 1000 : 0);
    const db = b.date?._seconds || (b.date ? new Date(b.date).getTime() / 1000 : 0);
    return da - db;
  });

  // Initialize stats for all members
  const memberMap = new Map();
  const playerStats = new Map();

  for (const m of members) {
    memberMap.set(m.id, m);
    playerStats.set(m.id, {
      memberId: m.id,
      name: m.name || "Cầu thủ",
      nickname: m.nickname || "",
      inactive: !!(m.inactive || m.isOpponent),
      elo: BASE_ELO,
      rank: 0,
      matchesPlayed: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      winRate: 0,
      recentForm: [],
      lastDelta: 0,
      missedStreak: 0,
      decayTotal: 0,
      confidence: 0,
      history: []
    });
  }

  // First pass: resolve valid matches so recency weight knows total count
  const validMatches = [];
  for (const m of sortedMatches) {
    if (m.isDeleted) continue;
    if (m.status && m.status !== "PUBLISHED") continue;
    // Match-mode games are against outsiders and do not rate group members.
    if (m.isChallenge) continue;

    const teams = m.teamsConfig || [];
    if (teams.length < 2) continue;

    let t0Members = (teams[0].members || []).map(x => (typeof x === "string" ? x : x?.id)).filter(Boolean);
    let t1Members = (teams[1].members || []).map(x => (typeof x === "string" ? x : x?.id)).filter(Boolean);

    // If config does not have member IDs, fallback to shares if loader provided
    if ((t0Members.length === 0 || t1Members.length === 0) && typeof getShares === "function") {
      const shares = await getShares(m.id, m);
      t0Members = [];
      t1Members = [];
      for (const s of shares) {
        if (s.teamId === teams[0].id) t0Members.push(s.memberId);
        else if (s.teamId === teams[1].id) t1Members.push(s.memberId);
      }
    }

    if (t0Members.length === 0 || t1Members.length === 0) continue;

    validMatches.push({
      m,
      teams,
      t0Members: Array.from(new Set(t0Members)),
      t1Members: Array.from(new Set(t1Members)),
    });
  }

  let processedMatches = 0;

  for (let matchIndex = 0; matchIndex < validMatches.length; matchIndex++) {
    const { m, teams, t0Members, t1Members } = validMatches[matchIndex];
    const participants = new Set([...t0Members, ...t1Members]);

    // Determine match outcome:
    // In football splitting: the team paying lower percent is the winner.
    // If equal percents, outcome is a draw.
    const p0 = teams[0].percent ?? 50;
    const p1 = teams[1].percent ?? 50;
    let score0 = 0.5;
    if (p0 < p1) score0 = 1; // Team 0 won
    else if (p0 > p1) score0 = 0; // Team 1 won

    // Calculate team average Elos
    const avg0 = t0Members.reduce((sum, id) => {
      const p = playerStats.get(id);
      return sum + (p ? p.elo : BASE_ELO);
    }, 0) / t0Members.length;

    const avg1 = t1Members.reduce((sum, id) => {
      const p = playerStats.get(id);
      return sum + (p ? p.elo : BASE_ELO);
    }, 0) / t1Members.length;

    const kForMatch = getRecencyKFactor(matchIndex, validMatches.length, K_FACTOR);
    const { deltaA, deltaB } = calculateEloDelta(avg0, avg1, score0, kForMatch);

    const matchDateStr = m.date?._seconds
      ? new Date(m.date._seconds * 1000).toISOString().slice(0, 10)
      : (m.date ? new Date(m.date).toISOString().slice(0, 10) : "");

    const team0Name = teams[0].name || teams[0].id || "Đội 1";
    const team1Name = teams[1].name || teams[1].id || "Đội 2";

    // Update Team 0 members
    for (const id of t0Members) {
      let stat = playerStats.get(id);
      if (!stat) {
        const mem = memberMap.get(id);
        stat = {
          memberId: id,
          name: mem?.name || "Cầu thủ",
          nickname: mem?.nickname || "",
          inactive: !!(mem?.inactive || mem?.isOpponent),
          elo: BASE_ELO,
          rank: 0,
          matchesPlayed: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          winRate: 0,
          recentForm: [],
          lastDelta: 0,
          missedStreak: 0,
          decayTotal: 0,
          confidence: 0,
          history: []
        };
        playerStats.set(id, stat);
      }
      stat.matchesPlayed += 1;
      stat.missedStreak = 0;
      const res = score0 === 1 ? "WIN" : score0 === 0.5 ? "DRAW" : "LOSS";
      if (res === "WIN") stat.wins += 1;
      else if (res === "DRAW") stat.draws += 1;
      else stat.losses += 1;

      stat.elo += deltaA;
      stat.lastDelta = deltaA;
      stat.recentForm.push(res === "WIN" ? "W" : res === "DRAW" ? "D" : "L");
      if (stat.recentForm.length > 5) stat.recentForm.shift();

      stat.history.push({
        matchId: m.id,
        date: matchDateStr,
        result: res,
        delta: deltaA,
        newElo: stat.elo,
        teamName: team0Name,
        opponentName: team1Name,
        scoreLabel: `${p0}% - ${p1}%`
      });
    }

    // Update Team 1 members
    for (const id of t1Members) {
      let stat = playerStats.get(id);
      if (!stat) {
        const mem = memberMap.get(id);
        stat = {
          memberId: id,
          name: mem?.name || "Cầu thủ",
          nickname: mem?.nickname || "",
          inactive: !!(mem?.inactive || mem?.isOpponent),
          elo: BASE_ELO,
          rank: 0,
          matchesPlayed: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          winRate: 0,
          recentForm: [],
          lastDelta: 0,
          missedStreak: 0,
          decayTotal: 0,
          confidence: 0,
          history: []
        };
        playerStats.set(id, stat);
      }
      stat.matchesPlayed += 1;
      stat.missedStreak = 0;
      const res = score0 === 0 ? "WIN" : score0 === 0.5 ? "DRAW" : "LOSS";
      if (res === "WIN") stat.wins += 1;
      else if (res === "DRAW") stat.draws += 1;
      else stat.losses += 1;

      stat.elo += deltaB;
      stat.lastDelta = deltaB;
      stat.recentForm.push(res === "WIN" ? "W" : res === "DRAW" ? "D" : "L");
      if (stat.recentForm.length > 5) stat.recentForm.shift();

      stat.history.push({
        matchId: m.id,
        date: matchDateStr,
        result: res,
        delta: deltaB,
        newElo: stat.elo,
        teamName: team1Name,
        opponentName: team0Name,
        scoreLabel: `${p1}% - ${p0}%`
      });
    }

    // Apply gentle inactivity decay for active players who already started playing
    // and skipped more than DECAY_GRACE_MATCHES consecutive matches.
    for (const [id, stat] of playerStats.entries()) {
      if (participants.has(id)) continue;
      if (stat.inactive || stat.matchesPlayed === 0) continue;
      stat.missedStreak += 1;
      const decay = calculateInactivityDecay(stat.elo, stat.missedStreak);
      if (decay > 0) {
        stat.elo -= decay;
        stat.decayTotal += decay;
        stat.lastDelta = -decay;
        stat.history.push({
          matchId: m.id,
          date: matchDateStr,
          result: "DECAY",
          delta: -decay,
          newElo: stat.elo,
          teamName: "Vắng mặt",
          opponentName: "Nghỉ liên tiếp",
          scoreLabel: `Nghỉ ${stat.missedStreak} trận`
        });
      }
    }

    processedMatches++;
  }

  // Calculate final winRates, confidence, tiers, and rank
  for (const stat of playerStats.values()) {
    stat.winRate = stat.matchesPlayed > 0
      ? Number(((stat.wins / stat.matchesPlayed) * 100).toFixed(1))
      : 0;
    stat.confidence = Number(
      Math.min(1, stat.matchesPlayed / MIN_GAMES_FOR_FULL_CONFIDENCE).toFixed(2)
    );
    stat.tier = getEloTier(stat.elo);
  }

  // Filter only active members for the active leaderboard.
  // Players with at least 3 matches rank cleanly by Elo ahead of provisional (<3) players
  // unless the provisional player has higher confidence.
  const activeList = Array.from(playerStats.values())
    .filter(p => !p.inactive)
    .sort((a, b) => {
      if (b.elo !== a.elo) return b.elo - a.elo;
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      if (b.winRate !== a.winRate) return b.winRate - a.winRate;
      if (b.matchesPlayed !== a.matchesPlayed) return b.matchesPlayed - a.matchesPlayed;
      return a.name.localeCompare(b.name);
    });

  activeList.forEach((item, index) => {
    item.rank = index + 1;
  });

  return {
    rankings: activeList,
    allStats: playerStats,
    totalMatches: processedMatches
  };
}

/**
 * Resolve a player's ELO rating with fallback to BASE_ELO (1000).
 * @param {number|undefined|null} rawElo
 * @param {number|undefined|null} fallbackElo
 * @returns {number}
 */
function resolvePlayerElo(rawElo, fallbackElo) {
  if (typeof rawElo === "number" && Number.isFinite(rawElo)) return Math.round(rawElo);
  if (typeof fallbackElo === "number" && Number.isFinite(fallbackElo)) return Math.round(fallbackElo);
  return BASE_ELO;
}

/**
 * Load member names and ELO ratings from Firestore for all members in teamsConfig.
 * @param {FirebaseFirestore.Firestore} db
 * @param {Array} teams
 * @returns {Promise<Map<string, { name?: string, elo?: number }>>}
 */
async function loadTeamMemberInfoMap(db, teams = []) {
  const infoById = new Map();
  const ids = new Set();

  for (const t of teams) {
    for (const m of (t.members || [])) {
      if (!m?.id) continue;
      ids.add(m.id);
      const prev = infoById.get(m.id) || {};
      infoById.set(m.id, {
        name: m.name || prev.name,
        elo: typeof m.elo === "number" && Number.isFinite(m.elo) ? m.elo : prev.elo,
      });
    }
  }

  const uniqueIds = Array.from(ids);
  if (uniqueIds.length === 0 || !db) return infoById;

  const docs = await Promise.all(
    uniqueIds.map((id) => db.collection("members").doc(id).get().catch(() => null))
  );
  for (const d of docs) {
    if (d && d.exists) {
      const data = d.data() || {};
      const prev = infoById.get(d.id) || {};
      infoById.set(d.id, {
        name: data.name || data.nickname || prev.name || "Không rõ",
        elo: typeof data.elo === "number" && Number.isFinite(data.elo) ? data.elo : prev.elo,
        avatarUrl: data.avatarUrl || data.accountAvatarUrl || prev.avatarUrl,
      });
    }
  }

  return infoById;
}

/**
 * Format team lineup breakdown for Slack including per-player ELO, team total/avg ELO, and match total ELO.
 * @param {Array} teams
 * @param {Map<string, { name?: string, elo?: number }>} [memberInfoById]
 * @returns {string}
 */
function formatTeamsLineupSlack(teams = [], memberInfoById = new Map()) {
  const nonEmptyTeams = (teams || []).filter((t) => (t.members || []).length > 0);
  if (nonEmptyTeams.length === 0) return "";

  const teamEntries = nonEmptyTeams.map((t, idx) => {
    const teamIcon = idx === 0 ? "🔵" : idx === 1 ? "🔴" : "🟡";
    const resolvedMembers = (t.members || []).map((m) => {
      const info = memberInfoById instanceof Map ? memberInfoById.get(m.id) : memberInfoById?.[m.id];
      return {
        name: info?.name || m.name || "Không rõ",
        elo: resolvePlayerElo(info?.elo, m.elo),
      };
    });
    const totalElo = resolvedMembers.reduce((sum, m) => sum + m.elo, 0);
    const avgElo = Math.round(totalElo / resolvedMembers.length);
    const lines = resolvedMembers
      .map((m) => `   👤 ${m.name} (⚡ ${m.elo})`)
      .join("\n");

    return {
      totalElo,
      markdown: `${teamIcon} *${t.name}* (${resolvedMembers.length} người · ⚡ Tổng ELO: *${totalElo}* · TB: ${avgElo}):\n${lines}`,
    };
  });

  const matchTotalElo = teamEntries.reduce((sum, te) => sum + te.totalElo, 0);
  const body = teamEntries.map((te) => te.markdown).join("\n\n");
  if (teamEntries.length < 2) return body;

  const diffSuffix = teamEntries.length === 2
    ? ` · Chênh lệch: *${Math.abs(teamEntries[0].totalElo - teamEntries[1].totalElo)} ELO*`
    : "";
  return `${body}\n\n📊 *Tổng ELO cả trận:* *${matchTotalElo}*${diffSuffix}`;
}

/**
 * Build Slack Block Kit blocks for team lineup with per-player 20x20 avatars.
 * Falls back to null if total blocks would exceed Slack's 50-block limit.
 */
function formatTeamsLineupSlackBlocks(
  teams = [],
  memberInfoById = new Map(),
  buildMemberContextBlock
) {
  if (typeof buildMemberContextBlock !== "function") return null;
  const nonEmptyTeams = (teams || []).filter((t) => (t.members || []).length > 0);
  if (nonEmptyTeams.length === 0) return [];

  const blocks = [];
  const teamTotals = [];

  nonEmptyTeams.forEach((t, idx) => {
    const teamIcon = idx === 0 ? "🔵" : idx === 1 ? "🔴" : "🟡";
    const resolvedMembers = (t.members || []).map((m) => {
      const info =
        memberInfoById instanceof Map
          ? memberInfoById.get(m.id)
          : memberInfoById?.[m.id];
      return {
        name: info?.name || m.name || "Không rõ",
        elo: resolvePlayerElo(info?.elo, m.elo),
        avatarUrl: info?.avatarUrl || m.avatarUrl,
      };
    });

    const totalElo = resolvedMembers.reduce((sum, m) => sum + m.elo, 0);
    const avgElo = Math.round(totalElo / resolvedMembers.length);
    teamTotals.push(totalElo);

    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `${teamIcon} *${t.name}* (${resolvedMembers.length} người · ⚡ Tổng ELO: *${totalElo}* · TB: ${avgElo}):`,
      },
    });

    for (const m of resolvedMembers) {
      blocks.push(
        buildMemberContextBlock({
          name: m.name,
          avatarUrl: m.avatarUrl,
          text: `*${m.name}* (⚡ ${m.elo})`,
        })
      );
    }
  });

  if (teamTotals.length >= 2) {
    const matchTotalElo = teamTotals.reduce((sum, v) => sum + v, 0);
    const diffSuffix =
      teamTotals.length === 2
        ? ` · Chênh lệch: *${Math.abs(teamTotals[0] - teamTotals[1])} ELO*`
        : "";
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `📊 *Tổng ELO cả trận:* *${matchTotalElo}*${diffSuffix}`,
      },
    });
  }

  // Leave room for header, body, footer, and CTA inside Slack's 50-block cap.
  if (blocks.length > 42) return null;
  return blocks;
}

/**
 * Determine participation tier from attendance rate (0-100).
 * @param {number} attendanceRate
 * @returns {'master' | 'diamond' | 'gold' | 'silver'}
 */
function getParticipationTier(attendanceRate) {
  if (attendanceRate >= 80) return "master";
  if (attendanceRate >= 60) return "diamond";
  if (attendanceRate >= 35) return "gold";
  return "silver";
}

function getMatchTimestampSeconds(dateVal) {
  if (!dateVal) return 0;
  if (typeof dateVal._seconds === "number") return dateVal._seconds;
  if (typeof dateVal.seconds === "number") return dateVal.seconds;
  if (typeof dateVal.toDate === "function") return Math.floor(dateVal.toDate().getTime() / 1000);
  const ms = new Date(dateVal).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

/**
 * Compute group participation leaderboard from chronological session history.
 * Used for non-team sports like badminton where ranking is based on attendance count.
 * @param {Array} members - List of member objects { id, name, nickname, avatarUrl, inactive, isOpponent }
 * @param {Array} matches - Chronological list of sessions { id, date, teamsConfig, status, isDeleted, isTest, venueName }
 * @param {Function} [getShares] - Optional async loader: async (matchId) => [{ memberId }]
 * @returns {Promise<{ rankings: Array, allStats: Map<string, object>, totalSessions: number }>}
 */
async function computeGroupParticipation(members, matches, getShares) {
  const sortedMatches = [...matches].sort(
    (a, b) => getMatchTimestampSeconds(a.date) - getMatchTimestampSeconds(b.date)
  );

  const memberMap = new Map();
  const playerStats = new Map();

  const ensureStat = (id) => {
    let stat = playerStats.get(id);
    if (!stat) {
      const mem = memberMap.get(id);
      stat = {
        memberId: id,
        name: mem?.name || "Thành viên",
        nickname: mem?.nickname || "",
        avatarUrl: mem?.avatarUrl || mem?.accountAvatarUrl || "",
        inactive: !!(mem?.inactive || mem?.isOpponent),
        rank: 0,
        tier: "silver",
        sessionsPlayed: 0,
        totalSessions: 0,
        attendanceRate: 0,
        currentStreak: 0,
        longestStreak: 0,
        lastAttendedDate: "",
        recentForm: [],
        history: [],
      };
      playerStats.set(id, stat);
    }
    return stat;
  };

  for (const m of members) {
    memberMap.set(m.id, m);
    ensureStat(m.id);
  }

  let totalSessions = 0;

  for (const m of sortedMatches) {
    if (m.isDeleted || m.isTest) continue;
    if (m.status && m.status !== "PUBLISHED") continue;

    const participantIds = new Set();
    const teams = Array.isArray(m.teamsConfig) ? m.teamsConfig : [];
    for (const team of teams) {
      for (const entry of team?.members || []) {
        const id = typeof entry === "string" ? entry : entry?.id;
        if (id) participantIds.add(id);
      }
    }

    if (participantIds.size === 0 && typeof getShares === "function") {
      const shares = await getShares(m.id, m);
      for (const s of shares || []) {
        if (s?.memberId) participantIds.add(s.memberId);
      }
    }

    if (participantIds.size === 0) continue;

    totalSessions += 1;
    const ts = getMatchTimestampSeconds(m.date);
    const dateStr = ts > 0 ? new Date(ts * 1000).toISOString().slice(0, 10) : "";
    const venueName = m.venueName || "";

    // Make sure any participant missing from the members list is still tracked.
    for (const id of participantIds) {
      ensureStat(id);
    }

    for (const [id, stat] of playerStats.entries()) {
      const attended = participantIds.has(id);
      if (attended) {
        stat.sessionsPlayed += 1;
        stat.currentStreak += 1;
        if (stat.currentStreak > stat.longestStreak) {
          stat.longestStreak = stat.currentStreak;
        }
        if (dateStr && dateStr > stat.lastAttendedDate) {
          stat.lastAttendedDate = dateStr;
        }
        stat.recentForm.push("P");
      } else {
        stat.currentStreak = 0;
        stat.recentForm.push("A");
      }
      if (stat.recentForm.length > 5) stat.recentForm.shift();

      stat.history.push({
        matchId: m.id,
        date: dateStr,
        status: attended ? "PRESENT" : "ABSENT",
        venueName,
        participantCount: participantIds.size,
      });
    }
  }

  for (const stat of playerStats.values()) {
    stat.totalSessions = totalSessions;
    stat.attendanceRate = totalSessions > 0
      ? Number(((stat.sessionsPlayed / totalSessions) * 100).toFixed(1))
      : 0;
    stat.tier = getParticipationTier(stat.attendanceRate);
  }

  const activeList = Array.from(playerStats.values())
    .filter((p) => !p.inactive)
    .sort((a, b) => {
      if (b.sessionsPlayed !== a.sessionsPlayed) return b.sessionsPlayed - a.sessionsPlayed;
      if (b.currentStreak !== a.currentStreak) return b.currentStreak - a.currentStreak;
      if (b.lastAttendedDate !== a.lastAttendedDate) {
        return b.lastAttendedDate.localeCompare(a.lastAttendedDate);
      }
      return a.name.localeCompare(b.name);
    });

  activeList.forEach((item, index) => {
    item.rank = index + 1;
  });

  return {
    rankings: activeList,
    allStats: playerStats,
    totalSessions,
  };
}

module.exports = {
  BASE_ELO,
  K_FACTOR,
  DECAY_GRACE_MATCHES,
  DECAY_PER_MISSED_MATCH,
  DECAY_FLOOR,
  RECENCY_RECENT_WINDOW,
  MIN_GAMES_FOR_FULL_CONFIDENCE,
  getRecencyKFactor,
  calculateInactivityDecay,
  calculateEloDelta,
  getEloTier,
  getParticipationTier,
  computeGroupElo,
  computeGroupParticipation,
  resolvePlayerElo,
  loadTeamMemberInfoMap,
  formatTeamsLineupSlack,
  formatTeamsLineupSlackBlocks,
};

