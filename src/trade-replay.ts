import type { PlayerMove } from './insights';

export interface ReplayPlayer {
  id: string;
  name: string;
  team: string | null;
  eligible: string[];
  projected: number | null;
  actual: number | null;
}
export interface ReplayWeek {
  week: number;
  slots: string[];
  games: { home: string; away: string }[];
  scores: Record<string, number>;
  players: ReplayPlayer[];
}
export interface ReplaySeason {
  teams: Record<string, string>;
  moves: PlayerMove[];
  weeks: ReplayWeek[];
  notes: string[];
}

export function replayTrades(season: ReplaySeason) {
  const trades = new Map<string, PlayerMove[]>();
  for (const move of season.moves) {
    if (move.type !== 'trade' || !move.from || !move.to || move.from === move.to) continue;
    const group = trades.get(move.id) ?? [];
    group.push(move);
    trades.set(move.id, group);
  }
  return [...trades.values()].sort((a, b) => a[0].timestamp - b[0].timestamp);
}

type Picks = Record<string, string>;
export const pickKey = (week: number, team: string, index: number) =>
  JSON.stringify([week, team, index]);

// Matchable player sets form a transversal matroid. Accepting players in descending
// weight order maximizes the total, provided earlier picks can move between slots.
function lineup(
  week: ReplayWeek,
  team: string,
  owned: ReplayPlayer[],
  pool: ReplayPlayer[],
  picks: Picks,
) {
  const starters = week.slots.map<ReplayPlayer | undefined>(() => undefined);
  const locked = new Set<number>();
  function insert(player: ReplayPlayer, seen = new Set<number>()): boolean {
    for (const [i, slot] of week.slots.entries()) {
      if (seen.has(i) || locked.has(i) || !player.eligible.includes(slot)) continue;
      seen.add(i);
      const prior = starters[i];
      if (!prior || insert(prior, seen)) {
        starters[i] = player;
        return true;
      }
    }
    return false;
  }

  // Reserve explicit choices before distributing automatic pickups.
  for (const [i, slot] of week.slots.entries()) {
    const id = picks[pickKey(week.week, team, i)];
    const player = id && pool.find((p) => p.id === id && p.eligible.includes(slot));
    if (player && !starters[i]) {
      starters[i] = player;
      locked.add(i);
    }
  }
  for (const player of owned
    .filter((p) => p.projected !== null)
    .sort((a, b) => b.projected! - a.projected!))
    insert(player);
  for (const player of pool) {
    if (starters.every(Boolean)) break;
    if (!Object.values(picks).includes(player.id)) insert(player);
  }
  const score =
    starters.length && starters.every((p) => p?.actual != null)
      ? Math.round(starters.reduce((sum, p) => sum + p!.actual!, 0) * 100) / 100
      : null;
  return { starters, score };
}

function replayWeek(week: ReplayWeek, moves: PlayerMove[], selected: string[], overrides: Picks) {
  const changed = new Set<string>();
  // Track consecutive reversed transfers. Any intervening real move, including
  // a drop and re-add, ends that player's counterfactual ownership.
  const reversed = new Map<string, { original: string; current: string }>();
  for (const move of moves) {
    if (move.week > week.week) break;
    const prior = reversed.get(move.playerId);
    if (move.type === 'trade' && selected.includes(move.id) && move.from && move.to) {
      reversed.set(move.playerId, {
        original: prior?.current === move.from ? prior.original : move.from,
        current: move.to,
      });
    } else reversed.delete(move.playerId);
  }
  const owners = new Map<string, string>();
  for (const player of week.players) {
    const transfer = reversed.get(player.id);
    if (transfer && player.team === transfer.current && transfer.original !== transfer.current) {
      owners.set(player.id, transfer.original);
      changed.add(transfer.current);
      changed.add(transfer.original);
    }
  }
  const playing = new Set(week.games.flatMap((g) => [g.home, g.away]));
  for (const team of changed) if (!playing.has(team)) changed.delete(team);
  const pool = week.players
    .filter((p) => p.team === null && p.actual !== null)
    .sort((a, b) => b.actual! - a.actual!);
  const used = new Set<string>();
  const lineups = new Map<string, ReturnType<typeof lineup> & { withTrades: number | null }>();
  const picks: Picks = {};
  for (const team of changed)
    week.slots.forEach((_, i) => {
      const key = pickKey(week.week, team, i);
      if (overrides[key]) picks[key] = overrides[key];
    });
  for (const team of [...changed].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    const owned = week.players.filter((p) => (owners.get(p.id) ?? p.team) === team);
    const result = lineup(
      week,
      team,
      owned,
      pool.filter((p) => !used.has(p.id)),
      picks,
    );
    for (const p of result.starters) if (p?.team === null) used.add(p.id);
    // Separate the effect of optimizing start/sit decisions on the real roster.
    const original = week.players.filter((p) => p.team === team);
    const withTrades = lineup(week, team, original, [], {}).score;
    lineups.set(team, { ...result, withTrades });
  }
  return { lineups, pool, picks };
}

type RecordLine = { wins: number; losses: number; ties: number };
function record(): RecordLine {
  return { wins: 0, losses: 0, ties: 0 };
}
export function simulateTrades(season: ReplaySeason, selected: string[], overrides: Picks = {}) {
  const moves = [...season.moves].sort((a, b) => a.week - b.week || a.timestamp - b.timestamp);
  const records = Object.keys(season.teams).map((team) => ({
    team,
    before: record(),
    after: record(),
    points: 0,
  }));
  const byTeam = new Map(records.map((r) => [r.team, r]));
  const games = season.weeks.flatMap((week) => {
    const { lineups, pool, picks } = replayWeek(week, moves, selected, overrides);
    return week.games.flatMap(({ home, away }) => {
      const sides = [home, away].map((team) => {
        const lineup = lineups.get(team);
        const before = week.scores[team];
        return { team, before, after: lineup ? lineup.score : before, lineup };
      });
      const [a, b] = sides;
      const complete = a.after !== null && b.after !== null;
      if (complete)
        sides.forEach((side, i) => {
          const row = byTeam.get(side.team)!;
          row.points += side.after! - side.before;
          for (const key of ['before', 'after'] as const) {
            const diff = side[key]! - sides[1 - i][key]!;
            row[key][diff > 0 ? 'wins' : diff < 0 ? 'losses' : 'ties']++;
          }
        });
      if (!a.lineup && !b.lineup) return [];
      const flipped = complete && Math.sign(a.before - b.before) !== Math.sign(a.after! - b.after!);
      return [{ week: week.week, slots: week.slots, sides, complete, flipped, pool, picks }];
    });
  });
  return { records, games };
}
