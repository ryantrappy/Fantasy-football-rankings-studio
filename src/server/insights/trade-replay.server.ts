import '@tanstack/react-start/server-only';
import type { ReplayPlayer, ReplaySeason, ReplayWeek } from '../../trade-replay';
import { mapConcurrent } from '../../util/map-concurrent';
import HttpException from '../exceptions/HttpException';
import { LeagueType, type League } from '../interfaces/league.interface';
import { getNflState } from '../nfl-week.server';
import EspnProvider, { type EspnAccess } from '../providers/espn.provider';
import SleeperProvider from '../providers/sleeper.provider';
import { sleeperWeeklyPoints } from './historical-projections.server';
import {
  espnMoves,
  sleeperMoves,
  sleeperNames,
  type EspnEntry,
  type EspnSnapshot,
  type SleeperScore,
  type SleeperTransaction,
} from './load.server';
import { sleeperSlot } from './projections';
import { espnRegularSeasonSchedule } from './schedule';

const through = (last: number) => Array.from({ length: Math.min(18, last) }, (_, i) => i + 1);
const points = (n?: number | null) => (n != null && Number.isFinite(n) ? n : null);

export async function loadTradeReplay(
  league: League,
  year: number,
  access: EspnAccess,
): Promise<ReplaySeason> {
  const season =
    league.leagueType === LeagueType.Sleeper
      ? await sleeperSeason(league, year)
      : await espnSeason(league, year, access);
  const missing: number[] = [];
  const poolGaps: number[] = [];
  const firstTrade = Math.min(...season.moves.filter((m) => m.type === 'trade').map((m) => m.week));
  season.weeks = season.weeks.filter(({ week, players, games, scores }) => {
    const teams = new Set(players.map((p) => p.team));
    if (
      !games.length ||
      games.some((g) => !(g.home in season.teams) || !(g.away in season.teams)) ||
      (week >= firstTrade && !players.some((p) => p.team !== null && p.projected !== null)) ||
      Object.keys(season.teams).some((id) => !Number.isFinite(scores[id]) || !teams.has(id)) ||
      new Set(players.map((p) => p.id)).size !== players.length
    ) {
      missing.push(week);
      return false;
    }
    if (week >= firstTrade && !teams.has(null)) poolGaps.push(week);
    return true;
  });
  if (missing.length)
    season.notes.push(
      'Incomplete scores, projections, schedule or ownership. Excluded weeks ' +
        missing.join(', ') +
        '.',
    );
  if (poolGaps.length)
    season.notes.push('Free-agent scores unavailable in weeks ' + poolGaps.join(', ') + '.');
  season.notes.push(
    'Projections may include later provider revisions. Rostered players without a weekly projection are skipped. Free agents are players with weekly scores outside all reported rosters. Waiver timing and reserve restrictions may differ.',
  );
  return season;
}

async function sleeperSeason(league: League, year: number): Promise<ReplaySeason> {
  const provider = new SleeperProvider(true);
  const season = await provider.resolveSeason(league.providerLeagueId ?? league.leagueId, year);
  const [state, teams, catalog] = await Promise.all([
    getNflState(),
    provider.getTeams(league, year, 1, season),
    sleeperNames(),
  ]);
  const settings = season.settings;
  const nflEnd =
    year < Number(state.season)
      ? 18
      : year > Number(state.season) || state.season_type === 'pre'
        ? 0
        : state.season_type === 'post'
          ? 18
          : state.leg - 1;
  const last = Math.min(
    nflEnd,
    settings?.last_scored_leg ?? 18,
    settings?.playoff_week_start ? settings.playoff_week_start - 1 : 18,
  );
  const slots = season.roster_positions?.filter((slot) => sleeperSlot(slot)) ?? [];
  const scoring = season.scoring_settings;
  if (
    !slots.length ||
    !scoring ||
    !Object.keys(scoring).length ||
    teams.length !== season.total_rosters
  )
    throw new HttpException(422, 'Sleeper team or lineup settings are incomplete.');
  const transactions = await mapConcurrent(through(last), 3, (week) =>
    provider.get<SleeperTransaction[]>(`${season.league_id}/transactions/${week}`),
  );
  const { moves } = sleeperMoves(transactions);
  const firstTrade = Math.min(...moves.filter((m) => m.type === 'trade').map((m) => m.week));
  const notes = [
    'Sleeper free-agent totals use weekly stats weighted by league settings. Positions come from the current Sleeper catalog.',
  ];
  if (settings?.league_average_match) notes.push('League median games are excluded.');
  const weeks = await mapConcurrent(
    through(last).filter((w) => w >= (settings?.start_week ?? 1)),
    3,
    async (week): Promise<ReplayWeek> => {
      const [rows, projected, stats] = await Promise.all([
        provider.get<SleeperScore[]>(`${season.league_id}/matchups/${week}`),
        week >= firstTrade
          ? sleeperWeeklyPoints('projections', year, week, scoring).catch(
              () => new Map<string, number>(),
            )
          : new Map<string, number>(),
        week >= firstTrade
          ? sleeperWeeklyPoints('stats', year, week, scoring).catch(() => new Map<string, number>())
          : new Map<string, number>(),
      ]);
      const scores: ReplayWeek['scores'] = {};
      const games: ReplayWeek['games'] = [];
      const players: ReplayPlayer[] = [];
      function add(id: string, team: string | null, actual: number | null) {
        const position = catalog.positions[id];
        const eligible = position
          ? [...new Set(slots)].filter((slot) => sleeperSlot(slot)?.accepts(position))
          : [];
        if (team !== null || eligible.length)
          players.push({
            id,
            team,
            name: catalog.names[id] ?? id,
            eligible,
            projected: points(projected.get(id)),
            actual,
          });
      }
      for (const row of rows) {
        const team = String(row.roster_id);
        const score = points(row.custom_points ?? row.points);
        if (score !== null) scores[team] = score;
        if (row.matchup_id != null) {
          const pair = rows.filter((r) => r.matchup_id === row.matchup_id);
          if (pair.length === 2 && row === pair[0])
            games.push({ home: team, away: String(pair[1].roster_id) });
        }
        for (const id of row.players ?? []) {
          stats.delete(id);
          const index = row.starters?.indexOf(id) ?? -1;
          add(id, team, points(row.players_points?.[id] ?? row.starters_points?.[index]));
        }
      }
      for (const [id, value] of stats) add(id, null, Math.round(value * 100) / 100);
      return { week, slots, scores, games, players };
    },
  );
  return {
    teams: Object.fromEntries(teams.map((t) => [t.teamId, t.teamName])),
    moves,
    weeks,
    notes,
  };
}

const espnSlots: Record<number, string> = {
  0: 'QB',
  2: 'RB',
  3: 'WRRB_FLEX',
  4: 'WR',
  5: 'REC_FLEX',
  6: 'TE',
  7: 'SUPER_FLEX',
  16: 'DEF',
  17: 'K',
  23: 'FLEX',
};
const positions: Record<number, string> = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 16: 'DST' };
async function espnSeason(league: League, year: number, access: EspnAccess): Promise<ReplaySeason> {
  const provider = new EspnProvider(access);
  const id = league.providerLeagueId ?? league.leagueId;
  const [meta, teams] = await Promise.all([
    provider.get<EspnSnapshot>(id, year, ['mSettings', 'mTeam', 'mMatchup', 'mMatchupScore']),
    provider.getTeams(league, year, 1),
  ]);
  const schedule = espnRegularSeasonSchedule(meta);
  const settings = meta.settings?.scheduleSettings;
  const slots = Object.entries(meta.settings?.rosterSettings?.lineupSlotCounts ?? {}).flatMap(
    ([key, n]) => ([20, 21].includes(+key) ? [] : Array.from({ length: n }, () => espnSlots[+key])),
  );
  if (
    !schedule ||
    !meta.status ||
    !slots.length ||
    slots.some((slot) => !slot) ||
    (settings?.matchupPeriodLength ?? 1) > 1 ||
    through(settings?.matchupPeriodCount ?? 0).some(
      (n) => (settings?.matchupPeriods?.[n]?.length ?? 1) > 1,
    )
  )
    throw new HttpException(
      422,
      'ESPN replay requires a published single-week schedule and supported starting slots.',
    );
  const last = Math.min(
    schedule.endWeek,
    meta.status.latestScoringPeriod - 1,
    meta.status.finalScoringPeriod,
  );
  const moves = espnMoves(
    await mapConcurrent(through(last), 3, (week) =>
      provider.get<EspnSnapshot>(id, year, ['mTransactions2'], week),
    ),
  );
  const firstTrade = Math.min(...moves.filter((m) => m.type === 'trade').map((m) => m.week));
  const weeks = await mapConcurrent(
    through(last).filter((w) => w >= (meta.status?.firstScoringPeriod ?? 1)),
    3,
    async (week): Promise<ReplayWeek> => {
      const [data, pool] = await Promise.all([
        provider.get<EspnSnapshot>(id, year, ['mMatchupScore', 'mBoxscore'], week),
        week >= firstTrade
          ? provider
              .get<{ id: number; players?: EspnEntry['playerPoolEntry'][] }>(
                id,
                year,
                ['kona_player_info'],
                week,
                {
                  limit: 1500,
                  filterStatsForScoringPeriodIds: { value: [week] },
                  filterStatsForSourceIds: { value: [0] },
                  filterStatsForSplitTypeIds: { value: [1] },
                },
              )
              .then((d) => d.players ?? [])
              .catch(() => [])
          : [],
      ]);
      const scores: ReplayWeek['scores'] = {};
      const games = schedule.fixtures.flatMap((f) =>
        f.week === week && f.awayTeamId ? [{ home: f.homeTeamId, away: f.awayTeamId }] : [],
      );
      const players: ReplayPlayer[] = [];
      const owned = new Set<string>();
      function add(entry: EspnEntry, team: string | null) {
        const p = entry.playerPoolEntry?.player;
        const id = String(entry.playerId ?? p?.id ?? '');
        if (!id || (team === null && owned.has(id))) return;
        if (team !== null) owned.add(id);
        const stat = (source: number) =>
          points(
            p?.stats?.find(
              (s) =>
                s.seasonId === year &&
                s.scoringPeriodId === week &&
                s.statSourceId === source &&
                s.statSplitTypeId === 1,
            )?.appliedTotal,
          );
        const actual = stat(0);
        const position = positions[p?.defaultPositionId ?? -1];
        const eligible =
          position && entry.lineupSlotId !== 21
            ? [...new Set(slots)].filter((slot) => sleeperSlot(slot)?.accepts(position))
            : [];
        if (team !== null || (actual !== null && eligible.length))
          players.push({ id, team, name: p?.fullName ?? id, eligible, projected: stat(1), actual });
      }
      for (const matchup of data.schedule ?? [])
        for (const side of [matchup.home, matchup.away]) {
          const score = points(side?.pointsByScoringPeriod?.[week]);
          if (!side || score === null) continue;
          const team = String(side.teamId);
          scores[team] = score;
          for (const entry of side.rosterForCurrentScoringPeriod?.entries ?? []) add(entry, team);
        }
      for (const row of pool) add({ lineupSlotId: 20, playerPoolEntry: row }, null);
      return { week, slots, scores, games, players };
    },
  );
  return {
    teams: Object.fromEntries(teams.map((t) => [t.teamId, t.teamName])),
    moves,
    weeks,
    notes: [
      'ESPN replacements are limited to returned weekly league scores. Transaction history may be incomplete.',
    ],
  };
}
