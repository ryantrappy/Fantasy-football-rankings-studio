import { sleeperDraft } from './draft';
import { sleeperPlayoffGames, espnPlayoffGames } from '../../history/competition/playoff-games';
import { espnRegularSeasonSchedule } from './schedule';
import { sleeperResults, espnResults, type BracketMatch, type EspnResultsData } from './results';
import { logServerError } from '../logging.server';
import { defaultSeason } from '../../util/rankings';
import '@tanstack/react-start/server-only';
import axios from 'axios';
import type { InsightsSource, PlayerMove, ScoreWeek } from '../../insights';
import type { League } from '../interfaces/league.interface';
import SleeperProvider from '../providers/sleeper.provider';
import EspnProvider, { type EspnAccess } from '../providers/espn.provider';
import { espnPlayoffSettings, sleeperPlayoffSettings } from './playoff-settings';
import { calculateInsights } from './calculate';
import { archivePlayoffForecast } from './archive.server';
import { cachedFutureProjection } from './projection-cache.server';
import { historicalSleeperProjections } from './historical-projections.server';
import { providerRequest } from '../providers/request-limit';
import { mapConcurrent } from '../../util/map-concurrent';
import {
  espnBestLineup,
  espnProjectionSnapshot,
  sleeperBestLineup,
  sleeperProjectionSnapshot,
  remainingProjectionWeeks,
  sleeperByeWeeks,
} from './projections';

async function mapWeeks<T>(weeks: number[], read: (week: number) => Promise<T>): Promise<T[]> {
  return mapConcurrent(weeks, 3, read);
}
const weeksThrough = (last: number) => Array.from({ length: Math.max(0, last) }, (_, i) => i + 1);
let namesCache:
  | {
      expires: number;
      names: Record<string, string>;
      positions: Record<string, string>;
      availability: Record<string, string | null>;
      teams: Record<string, string>;
      espnIds?: Record<string, string>;
    }
  | undefined;
let namesPending: Promise<NonNullable<typeof namesCache>> | undefined;
export function sleeperNames() {
  if (namesCache && namesCache.expires > Date.now()) return Promise.resolve(namesCache);
  if (!namesPending)
    namesPending = loadPlayerCatalog().finally(() => {
      namesPending = undefined;
    });
  return namesPending;
}
async function loadPlayerCatalog() {
  const { data } = await providerRequest(() =>
    axios.get<
      Record<
        string,
        {
          full_name?: string;
          first_name?: string;
          last_name?: string;
          position?: string;
          team?: string;
          injury_status?: string | null;
          status?: string;
          espn_id?: number | string | null;
        }
      >
    >('https://api.sleeper.app/v1/players/nfl', { timeout: 20000 }),
  );
  const names = Object.fromEntries(
    Object.entries(data).map(([id, p]) => [
      id,
      p.full_name || [p.first_name, p.last_name].filter(Boolean).join(' ') || id,
    ]),
  );
  const positions = Object.fromEntries(
    Object.entries(data)
      .filter(([, p]) => !!p.position)
      .map(([id, p]) => [id, p.position === 'DEF' ? 'DST' : p.position!]),
  );
  const availability = Object.fromEntries(
    Object.entries(data).map(([id, p]) => [id, p.injury_status || p.status || null]),
  );
  const teams = Object.fromEntries(
    Object.entries(data)
      .filter(([, p]) => p.team)
      .map(([id, p]) => [id, p.team!]),
  );
  const espnIds = Object.fromEntries(
    Object.entries(data).flatMap(([id, player]) =>
      player.espn_id && /^\d+$/.test(String(player.espn_id)) ? [[id, String(player.espn_id)]] : [],
    ),
  );
  namesCache = {
    expires: Date.now() + 5 * 60 * 1000,
    names,
    positions,
    availability,
    teams,
    espnIds,
  };
  return namesCache;
}
export interface SleeperScore {
  players?: string[];
  matchup_id?: number | null;
  roster_id: number;
  points: number;
  custom_points?: number | null;
  starters?: string[];
  players_points?: Record<string, number>;
  starters_points?: number[];
}
interface SleeperProjectionRow {
  player_id?: string;
  stats?: Record<string, number>;
}
export interface SleeperTransaction {
  transaction_id: string;
  status: string;
  type: string;
  leg: number;
  status_updated: number;
  adds?: Record<string, number> | null;
  drops?: Record<string, number> | null;
  draft_picks?: unknown[];
}
interface SleeperRosterSnapshot {
  roster_id: number;
  players?: string[] | null;
  starters?: string[] | null;
  reserve?: string[] | null;
  taxi?: string[] | null;
}
async function loadSleeper(league: League, year: number): Promise<InsightsSource> {
  const provider = new SleeperProvider(true);
  const season = await provider.resolveSeason(league.providerLeagueId ?? league.leagueId, year);
  const draftRead = sleeperDraft(season.league_id);
  // Handle early catalog failures immediately; consumers keep their existing fallbacks.
  let catalogRead = season.roster_positions?.length
    ? sleeperNames().then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      )
    : undefined;
  const readCatalog = async () => {
    if (!catalogRead) return sleeperNames();
    const result = await catalogRead;
    if ('error' in result) {
      catalogRead = undefined;
      throw result.error;
    }
    return result.value;
  };
  const [{ data: state }, teams] = await Promise.all([
    providerRequest(() =>
      axios.get<{ season: string; leg: number; season_type: string }>(
        'https://api.sleeper.app/v1/state/nfl',
        { timeout: 10000 },
      ),
    ),
    provider.getTeams(league, year, 1, season),
  ]);
  const nflCompletedWeek =
    year < Number(state.season)
      ? 18
      : year > Number(state.season) || state.season_type === 'pre'
        ? 0
        : state.season_type === 'post'
          ? 18
          : Math.max(0, Math.min(18, state.leg - 1));
  const completedWeek = Math.min(
    nflCompletedWeek,
    season.settings?.last_scored_leg ?? nflCompletedWeek,
  );
  const configuredStart = season.settings?.start_week ?? 1;
  const reportingStartWeek =
    Number.isInteger(configuredStart) && configuredStart >= 1 && configuredStart <= 18
      ? configuredStart
      : undefined;
  const regularEnd = season.settings?.playoff_week_start
    ? Math.min(18, season.settings.playoff_week_start - 1)
    : completedWeek;
  const futureRead = mapWeeks(
    weeksThrough(regularEnd).filter((w) => w > completedWeek),
    async (week) => {
      try {
        return {
          week,
          rows: await provider.get<SleeperScore[]>(`${season.league_id}/matchups/${week}`),
        };
      } catch {
        return { week, rows: [] as SleeperScore[] };
      }
    },
  );
  const bracketRead =
    season.status === 'complete' ||
    (season.settings?.playoff_week_start && completedWeek >= season.settings.playoff_week_start)
      ? Promise.allSettled([
          provider.get<BracketMatch[]>(`${season.league_id}/winners_bracket`),
          provider.get<BracketMatch[]>(`${season.league_id}/losers_bracket`),
        ])
      : undefined;
  let rosterSnapshot: InsightsSource['rosterSnapshot'];
  let rosterSnapshotNote: string;
  if (year !== Number(state.season)) {
    rosterSnapshotNote = `Historical ${year} roster ownership snapshots are unavailable; current ownership was not substituted.`;
  } else {
    try {
      const rosters = await provider.get<SleeperRosterSnapshot[]>(`${season.league_id}/rosters`);
      rosterSnapshot = {
        capturedAt: new Date().toISOString(),
        teams: rosters.map((roster) => {
          const ineligible = new Set([...(roster.reserve || []), ...(roster.taxi || [])]);
          const owned = [...new Set(roster.players || [])].filter((id) => !ineligible.has(id));
          const starters = [...new Set(roster.starters || [])].filter(
            (id) => id !== '0' && owned.includes(id),
          );
          return {
            teamId: String(roster.roster_id),
            starters,
            bench: owned.filter((id) => !starters.includes(id)),
          };
        }),
      };
      rosterSnapshotNote = 'Latest current-season roster ownership was retrieved from Sleeper.';
    } catch (error) {
      logServerError('insights.sleeperRoster', error, 502);
      rosterSnapshotNote =
        'Current Sleeper roster ownership could not be loaded, so current depth claims are omitted.';
    }
  }
  const [weekly, transactions] = await Promise.all([
    mapWeeks(
      weeksThrough(completedWeek).filter((week) => week >= (reportingStartWeek ?? 1)),
      async (week) => {
        const rows = await provider.get<SleeperScore[]>(`${season.league_id}/matchups/${week}`);
        let projections = new Map<string, number>();
        let projectionUnavailable = false;
        if (
          Object.keys(season.scoring_settings ?? {}).length &&
          rows.some((row) => row.starters?.some((id) => id !== '0'))
        ) {
          try {
            projections = await historicalSleeperProjections(year, week, season.scoring_settings!);
          } catch (error) {
            logServerError('insights.sleeperHistoricalProjections', error, 502);
            projectionUnavailable = true;
          }
        }
        return { week, rows, projections, projectionUnavailable };
      },
    ),
    mapWeeks(weeksThrough(Math.min(18, completedWeek + 1)), (week) =>
      provider.get<SleeperTransaction[]>(`${season.league_id}/transactions/${week}`),
    ),
  ]);
  const scores: ScoreWeek[] = weekly.flatMap(({ week, rows, projections }) =>
    rows.map((r) => ({
      teamId: String(r.roster_id),
      opponentTeamId:
        (!season.settings?.playoff_week_start || week < season.settings.playoff_week_start) &&
        r.matchup_id != null &&
        rows.filter((p) => p.matchup_id === r.matchup_id).length === 2
          ? String(
              rows.find((p) => p.matchup_id === r.matchup_id && p.roster_id !== r.roster_id)!
                .roster_id,
            )
          : null,
      week,
      actual: r.custom_points ?? r.points,
      projected: null,
      projectionSource: projections.size
        ? 'Sleeper historical weekly projections, scored with this season’s league settings; retrieved retrospectively, not independently archived pre-kickoff.'
        : undefined,
      players: Object.entries(r.players_points || {})
        .filter(([, points]) => Number.isFinite(points))
        .map(([playerId, points]) => ({ playerId, points })),
      rosterComplete:
        Array.isArray(r.players) &&
        r.players.length > 0 &&
        r.players.every((id) => Number.isFinite(r.players_points?.[id])),
      lineupAvailable:
        Array.isArray(r.starters) &&
        r.starters
          .filter((id) => id !== '0')
          .every((id) =>
            Number.isFinite(r.players_points?.[id] ?? r.starters_points?.[r.starters!.indexOf(id)]),
          ),
      starters: (r.starters || [])
        .filter((id) => id !== '0')
        .map((playerId) => ({
          playerId,
          ...(projections.has(playerId) ? { projected: projections.get(playerId)! } : {}),
          points:
            r.players_points?.[playerId] ??
            r.starters_points?.[(r.starters || []).indexOf(playerId)] ??
            0,
        })),
    })),
  );
  const projectionWeek = completedWeek + 1;
  const playoffSettings = sleeperPlayoffSettings(season.settings, teams, year);
  let playoffProjection: InsightsSource['playoffProjection'];
  let forecastContext: InsightsSource['forecastContext'];
  const partialFailures: NonNullable<InsightsSource['partialFailures']> = [];
  const missingProjectionWeeks = weekly
    .filter(({ projectionUnavailable }) => projectionUnavailable)
    .map(({ week }) => week);
  if (missingProjectionWeeks.length)
    partialFailures.push({
      section: 'Projection luck',
      message: `Historical Sleeper projections could not be retrieved for weeks ${missingProjectionWeeks.join(', ')}; affected player projections and matchup replays remain unavailable.`,
    });
  if (
    Number(state.season) === year &&
    state.season_type === 'regular' &&
    projectionWeek === state.leg &&
    projectionWeek <= Math.min(18, season.settings?.playoff_week_start ?? 18)
  ) {
    const catalog = await readCatalog().catch(() => ({
      positions: {},
      availability: {},
      teams: {},
    }));
    const byeWeekByPlayer = await providerRequest(() =>
      axios.get<{ week: number; home: string; away: string }[]>(
        `https://api.sleeper.app/schedule/nfl/regular/${year}`,
        { timeout: 10000 },
      ),
    )
      .then(({ data }) => sleeperByeWeeks(data, catalog.teams))
      .catch(() => ({}));
    const ownedIds = new Set(
      (rosterSnapshot?.teams || []).flatMap((team) => [...team.starters, ...team.bench]),
    );
    forecastContext = {
      rosterSlots: season.roster_positions || [],
      injuryStatuses: Object.fromEntries(
        Object.entries(catalog.availability).filter(([id, status]) => ownedIds.has(id) && !!status),
      ) as Record<string, string>,
      byeWeeks: Object.fromEntries(
        Object.entries(byeWeekByPlayer).filter(([id]) => ownedIds.has(id)),
      ),
    };
    const failed: number[] = [];
    const weeklyProjections = await mapWeeks(
      playoffSettings ? remainingProjectionWeeks(playoffSettings, completedWeek) : [projectionWeek],
      async (week) => {
        try {
          const read = async () => {
            const response = await providerRequest(() =>
              axios.get<SleeperProjectionRow[]>(
                `https://api.sleeper.app/projections/nfl/${year}/${week}`,
                {
                  params: {
                    season_type: 'regular',
                    'position[]': ['FLEX', 'K', 'QB', 'RB', 'TE', 'WR', 'DEF', 'DL', 'LB', 'DB'],
                  },
                  timeout: 10000,
                },
              ),
            );
            return sleeperProjectionSnapshot(
              week,
              teams.map((team) => team.teamId),
              rosterSnapshot?.teams || [],
              response.data,
              season.scoring_settings || {},
              season.roster_positions || [],
              catalog.positions,
              week === projectionWeek ? catalog.availability : {},
              byeWeekByPlayer,
            );
          };
          return week === projectionWeek
            ? await read()
            : await cachedFutureProjection(
                {
                  provider: 'Sleeper',
                  leagueId: league.leagueId,
                  providerLeagueId: league.providerLeagueId ?? league.leagueId,
                  year,
                  week,
                  teams: teams.map((team) => team.teamId),
                  rosters: rosterSnapshot?.teams,
                  scoring: season.scoring_settings,
                  slots: season.roster_positions,
                  positions: Object.fromEntries(
                    Object.entries(catalog.positions).filter(([id]) => ownedIds.has(id)),
                  ),
                  byeWeeks: forecastContext?.byeWeeks,
                },
                read,
              );
        } catch (error) {
          logServerError('insights.sleeperProjections', error, 502);
          failed.push(week);
          return {
            provider: 'Sleeper' as const,
            week,
            teamPoints: {},
            coveredStarters: 0,
            totalStarters: 0,
            note: 'Sleeper projections could not be loaded; the forecast uses historical scoring only.',
          };
        }
      },
    );
    playoffProjection = { ...weeklyProjections[0], weekly: weeklyProjections };
    if (failed.includes(projectionWeek)) {
      partialFailures.push({
        section: 'Playoff simulation',
        message: 'Current-week Sleeper projections are unavailable; historical scoring is used.',
      });
    }
    if (failed.some((week) => week !== projectionWeek))
      partialFailures.push({
        section: 'Playoff simulation',
        message: `Sleeper projections are unavailable for weeks ${failed
          .filter((week) => week !== projectionWeek)
          .sort((a, b) => a - b)
          .join(', ')}; historical scoring is used for those weeks.`,
      });
  }
  const { unique, moves } = sleeperMoves(transactions);
  let results: InsightsSource['results'];
  let playoffGames: InsightsSource['playoffGames'];
  const resultNotes: string[] = [];
  if (bracketRead) {
    const brackets = await bracketRead;
    for (const result of brackets)
      if (result.status === 'rejected') {
        logServerError('insights.sleeperResults', result.reason, 502);
        resultNotes.push(
          'Some playoff/finish data could not be loaded. Missing results are excluded from achievement totals.',
        );
        if (!partialFailures.some((issue) => issue.section === 'League summary and final finishes'))
          partialFailures.push({
            section: 'League summary and final finishes',
            message:
              'Some playoff bracket results are unavailable; missing achievements are excluded rather than counted as zero.',
          });
      }
    playoffGames =
      brackets[0].status === 'fulfilled' && Array.isArray(brackets[0].value)
        ? sleeperPlayoffGames(
            brackets[0].value,
            playoffSettings?.rules?.roundWeeks ?? [],
            scores,
            completedWeek,
          )
        : undefined;
    results = sleeperResults(
      teams.map((t) => t.teamId),
      season.settings?.playoff_teams,
      season.status === 'complete',
      brackets[0].status === 'fulfilled' && Array.isArray(brackets[0].value)
        ? brackets[0].value
        : [],
      brackets[1].status === 'fulfilled' && Array.isArray(brackets[1].value)
        ? brackets[1].value
        : [],
    );
  }
  let catalog = { names: {}, positions: {} };
  if (
    moves.length ||
    rosterSnapshot ||
    season.roster_positions?.length ||
    scores.some((score) => score.starters.length)
  )
    try {
      catalog = await readCatalog();
    } catch (error) {
      logServerError('insights.sleeperRosterCatalog', error, 502);
      if (rosterSnapshot) {
        rosterSnapshot = undefined;
        rosterSnapshotNote =
          'Current Sleeper roster player details could not be loaded, so current depth claims are omitted.';
      }
    }
  for (const score of scores) {
    score.rosterComplete =
      score.rosterComplete === true &&
      !!score.players?.every((p) => !!(catalog.positions as Record<string, string>)[p.playerId]);
    if (season.roster_positions?.length && score.players?.length)
      score.bestLineup = sleeperBestLineup(
        score.starters.map((player) => player.playerId),
        score.players,
        season.roster_positions,
        catalog.positions,
      );
  }
  const future = await futureRead;
  const forecastSchedule = [...weekly, ...future].flatMap(({ week, rows }) => {
    const groups = new Map<number, string[]>();
    for (const row of rows)
      if (row.matchup_id != null) {
        const group = groups.get(row.matchup_id) || [];
        group.push(String(row.roster_id));
        groups.set(row.matchup_id, group);
      }
    return [...groups.values()]
      .filter((group) => group.length === 2)
      .map(([homeTeamId, awayTeamId]) => ({ week, homeTeamId, awayTeamId }));
  });
  return {
    ...(await draftRead),
    forecastSchedule,
    regularSeasonSchedule: season.settings?.playoff_week_start
      ? {
          endWeek: regularEnd,
          fixtures: forecastSchedule.filter((f) => f.week <= regularEnd),
        }
      : undefined,
    forecastContext,
    playoffProjection,
    playoffSettings,
    completedWeek,
    reportingStartWeek,
    teams,
    scores,
    moves,
    moveCoverage: {
      weeks: weeksThrough(Math.min(18, completedWeek + 1)),
      types: ['trade', 'pickup', 'drop'],
      complete: true,
      note: 'All requested Sleeper transaction weeks and trade/pickup/drop categories were retrieved. Completeness covers only these weeks, excluding pre-season and deleted provider records; waiver/free-agent subtype is unsupported.',
    },
    results,
    playoffGames,
    playerNames: catalog.names,
    playerPositions: catalog.positions,
    rosterSnapshot,
    rosterSnapshotNote,
    draftPickTradeIds: unique
      .filter((t) => t.type === 'trade' && t.draft_picks?.length)
      .map((t) => t.transaction_id),
    draftPickTrades: unique.filter((t) => t.type === 'trade' && t.draft_picks?.length).length,
    partialFailures,
    notes: [
      ...resultNotes,
      'Sleeper’s documented API does not provide historical lineup projections. Projection luck uses available season/week-specific forecasts from Sleeper’s undocumented projection endpoint, scored with the selected season’s league settings. These retrospective reads may reflect provider revisions and are not independently archived pre-kickoff snapshots. Scoring trends continue to show actual points and league-median results. Positional comparisons use Sleeper’s current primary-position catalog.',
    ],
  };
}
export interface EspnEntry {
  lineupSlotId: number;
  playerId?: number;
  playerPoolEntry?: {
    player?: {
      id?: number;
      fullName?: string;
      defaultPositionId?: number;
      injuryStatus?: string;
      proTeamId?: number;
      stats?: {
        scoringPeriodId: number;
        seasonId: number;
        statSourceId: number;
        statSplitTypeId: number;
        appliedTotal: number;
      }[];
    };
  };
}
interface EspnSide {
  teamId: number;
  pointsByScoringPeriod?: Record<string, number>;
  rosterForCurrentScoringPeriod?: { entries: EspnEntry[] };
}
interface EspnTransaction {
  id: string;
  type: string;
  status: string;
  scoringPeriodId: number;
  processDate?: number;
  proposedDate: number;
  items?: { type: string; playerId: number; fromTeamId: number; toTeamId: number }[];
}
export interface EspnSnapshot extends EspnResultsData {
  id: number;
  status?: {
    firstScoringPeriod?: number;
    latestScoringPeriod: number;
    finalScoringPeriod: number;
    isPlayoffMatchupEdited?: boolean;
  };
  schedule?: {
    home?: EspnSide;
    away?: EspnSide;
    playoffTierType?: string;
    matchupPeriodId?: number;
  }[];
  transactions?: EspnTransaction[];
}
interface EspnRosterData {
  id: number;
  teams?: { id: number; roster?: { entries?: EspnEntry[] } }[];
}
async function loadEspn(
  league: League,
  year: number,
  access: EspnAccess,
  provider = new EspnProvider(access),
): Promise<InsightsSource> {
  const [meta, teams] = await Promise.all([
    provider.get<EspnSnapshot>(league.providerLeagueId ?? league.leagueId, year, [
      'mSettings',
      'mTeam',
      'mMatchup',
      // mMatchup alone omits playoffTierType, even for completed historical seasons.
      'mMatchupScore',
    ]),
    provider.getTeams(league, year, 1),
  ]);
  if (!meta.status) throw new Error('ESPN season status unavailable');
  const completedWeek = Math.max(
    0,
    Math.min(18, meta.status.finalScoringPeriod, meta.status.latestScoringPeriod - 1),
  );
  const calendar = espnRegularSeasonSchedule(meta);
  const configuredStart =
    meta.status.firstScoringPeriod ??
    (calendar
      ? Math.min(...(meta.settings?.scheduleSettings?.matchupPeriods?.['1'] ?? [1]))
      : undefined);
  const reportingStartWeek =
    Number.isInteger(configuredStart) && configuredStart! >= 1 && configuredStart! <= 18
      ? configuredStart
      : undefined;
  let currentRosters: EspnRosterData | undefined;
  let rosterSnapshotNote: string;
  if (year !== defaultSeason()) {
    rosterSnapshotNote = `Historical ${year} roster ownership snapshots are unavailable; current ownership was not substituted.`;
  } else {
    try {
      currentRosters = await provider.get<EspnRosterData>(
        league.providerLeagueId ?? league.leagueId,
        year,
        ['mRoster'],
        meta.status.latestScoringPeriod,
      );
      rosterSnapshotNote = 'Latest current-season roster ownership was retrieved from ESPN.';
    } catch (error) {
      logServerError('insights.espnRoster', error, 502);
      rosterSnapshotNote =
        'Current ESPN roster ownership could not be loaded, so current depth claims are omitted.';
    }
  }
  const [weekly, transactions] = await Promise.all([
    mapWeeks(
      weeksThrough(completedWeek).filter((week) => week >= (reportingStartWeek ?? 1)),
      async (week) => ({
        week,
        data: await provider.get<EspnSnapshot>(
          league.providerLeagueId ?? league.leagueId,
          year,
          ['mMatchupScore', 'mBoxscore'],
          week,
        ),
      }),
    ),
    mapWeeks(weeksThrough(Math.min(18, completedWeek + 1)), (week) =>
      provider.get<EspnSnapshot>(
        league.providerLeagueId ?? league.leagueId,
        year,
        ['mTransactions2'],
        week,
      ),
    ),
  ]);
  const playerNames: Record<string, string> = {};
  const playerPositions: Record<string, string> = {};
  const rosterSnapshot: InsightsSource['rosterSnapshot'] = currentRosters
    ? {
        capturedAt: new Date().toISOString(),
        teams: (currentRosters.teams || []).map((team) => {
          const starters: string[] = [];
          const bench: string[] = [];
          for (const entry of team.roster?.entries || []) {
            const player = entry.playerPoolEntry?.player;
            const id = entry.playerId ?? player?.id;
            if (id == null) continue;
            const playerId = String(id);
            if (player?.fullName) playerNames[playerId] = player.fullName;
            const position = (
              { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 16: 'DST' } as Record<number, string>
            )[player?.defaultPositionId ?? -1];
            if (position) playerPositions[playerId] = position;
            (entry.lineupSlotId === 20 || entry.lineupSlotId === 21 ? bench : starters).push(
              playerId,
            );
          }
          return { teamId: String(team.id), starters, bench };
        }),
      }
    : undefined;
  const scores: ScoreWeek[] = [];
  for (const { week, data } of weekly) {
    const opponents = new Map<number, string>();
    const matchupWeeks = new Map<number, number[]>();
    for (const matchup of data.schedule || []) {
      const { home, away } = matchup;
      if (
        matchup.playoffTierType === 'NONE' &&
        home?.pointsByScoringPeriod?.[week] != null &&
        away?.pointsByScoringPeriod?.[week] != null
      ) {
        opponents.set(home.teamId, String(away.teamId));
        opponents.set(away.teamId, String(home.teamId));
        const settings = meta.settings?.scheduleSettings;
        const published = settings?.matchupPeriods?.[String(matchup.matchupPeriodId)];
        const weeks = published?.includes(week)
          ? [...published].sort((a, b) => a - b)
          : settings?.matchupPeriodLength === 1
            ? [week]
            : [];
        matchupWeeks.set(home.teamId, weeks);
        matchupWeeks.set(away.teamId, weeks);
      }
    }
    const sides = new Map<number, EspnSide>();
    for (const matchup of data.schedule || [])
      for (const side of [matchup.home, matchup.away])
        if (side?.pointsByScoringPeriod?.[week] != null) sides.set(side.teamId, side);
    for (const side of sides.values()) {
      const entries = side.rosterForCurrentScoringPeriod?.entries || [];
      for (const entry of entries) {
        const p = entry.playerPoolEntry?.player;
        if (p?.id && p.fullName) playerNames[String(p.id)] = p.fullName;
        const position = (
          { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 16: 'DST' } as Record<number, string>
        )[p?.defaultPositionId ?? -1];
        if (p?.id && position) playerPositions[String(p.id)] = position;
      }
      const lineup = entries.filter((e) => ![20, 21].includes(e.lineupSlotId));
      const stat = (entry: EspnEntry, source: number) =>
        entry.playerPoolEntry?.player?.stats?.find(
          (s) =>
            s.seasonId === year &&
            s.scoringPeriodId === week &&
            s.statSourceId === source &&
            s.statSplitTypeId === 1,
        )?.appliedTotal;
      const projections = lineup.map((e) => stat(e, 1));
      scores.push({
        teamId: String(side.teamId),
        opponentTeamId: opponents.get(side.teamId) ?? null,
        matchupWeeks: matchupWeeks.get(side.teamId),
        week,
        actual: side.pointsByScoringPeriod![week],
        lineupAvailable:
          !!side.rosterForCurrentScoringPeriod &&
          lineup.every((e) => e.playerId != null && Number.isFinite(stat(e, 0))),
        players: entries
          .filter((e) => e.playerId != null && Number.isFinite(stat(e, 0)))
          .map((e) => ({ playerId: String(e.playerId), points: stat(e, 0)! })),
        projected:
          lineup.length && projections.every((p) => Number.isFinite(p))
            ? projections.reduce<number>((sum, p) => sum + p!, 0)
            : null,
        projectionSource:
          'ESPN historical weekly projections for this season and scoring period; retrieved retrospectively, not independently archived pre-kickoff.',
        rosterComplete:
          !!side.rosterForCurrentScoringPeriod &&
          entries.length > 0 &&
          entries
            .filter((e) => e.lineupSlotId !== 21)
            .every(
              (e) =>
                e.playerId != null &&
                Number.isFinite(stat(e, 0)) &&
                !!playerPositions[String(e.playerId)],
            ),
        bestLineup: espnBestLineup(year, week, entries),
        starters: lineup
          .filter((e) => e.playerId != null && stat(e, 0) != null)
          .map((e) => ({
            playerId: String(e.playerId),
            points: stat(e, 0)!,
            projected: Number.isFinite(stat(e, 1)) ? stat(e, 1)! : null,
            position: playerPositions[String(e.playerId)],
          })),
      });
    }
  }
  const projectionWeek = meta.status.latestScoringPeriod;
  const playoffSettings = espnPlayoffSettings(meta, year);
  const regularSeasonSchedule = espnRegularSeasonSchedule(meta);
  let playoffProjection: InsightsSource['playoffProjection'];
  let forecastContext: InsightsSource['forecastContext'];
  const partialFailures: NonNullable<InsightsSource['partialFailures']> = [];
  if (
    year === defaultSeason() &&
    projectionWeek === completedWeek + 1 &&
    !!meta.settings?.scheduleSettings?.matchupPeriodCount &&
    projectionWeek <=
      Math.min(
        18,
        (regularSeasonSchedule?.endWeek ??
          meta.settings?.scheduleSettings?.matchupPeriodCount ??
          0) + 1,
      )
  ) {
    const byeWeekByProTeam = await providerRequest(() =>
      axios.get<{
        settings?: { proTeams?: { id: number; byeWeek?: number }[] };
      }>(`https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${year}`, {
        params: { view: 'proTeamSchedules_wl' },
        timeout: 10000,
      }),
    )
      .then(({ data }) =>
        Object.fromEntries(
          (data.settings?.proTeams || [])
            .filter((team) => team.byeWeek)
            .map((team) => [String(team.id), team.byeWeek!]),
        ),
      )
      .catch(() => ({}));
    const ownedEntries = (currentRosters?.teams || []).flatMap(
      (team) => team.roster?.entries || [],
    );
    forecastContext = {
      rosterSlots: meta.settings?.rosterSettings?.lineupSlotCounts || {},
      injuryStatuses: Object.fromEntries(
        ownedEntries.flatMap((entry) => {
          const player = entry.playerPoolEntry?.player;
          const id = entry.playerId ?? player?.id;
          return id != null && player?.injuryStatus
            ? [[String(id), player.injuryStatus] as const]
            : [];
        }),
      ),
      byeWeeks: Object.fromEntries(
        ownedEntries.flatMap((entry) => {
          const player = entry.playerPoolEntry?.player;
          const id = entry.playerId ?? player?.id;
          const bye = byeWeekByProTeam[String(player?.proTeamId)];
          return id != null && bye ? [[String(id), bye] as const] : [];
        }),
      ),
    };
    const ownership = currentRosters?.teams?.map((team) => ({
      teamId: team.id,
      rosterForCurrentScoringPeriod: { entries: team.roster?.entries || [] },
    }));
    const failed: number[] = [];
    const weeklyProjections = await mapWeeks(
      playoffSettings
        ? remainingProjectionWeeks(
            {
              ...playoffSettings,
              regularSeasonEnd: regularSeasonSchedule?.endWeek ?? playoffSettings.regularSeasonEnd,
            },
            completedWeek,
          )
        : [projectionWeek],
      async (week) => {
        try {
          const read = async () => {
            const projectionData = await provider.get<EspnSnapshot>(
              league.providerLeagueId ?? league.leagueId,
              year,
              ['mMatchupScore', 'mBoxscore'],
              week,
            );
            const sides = (projectionData.schedule || []).flatMap((matchup) =>
              [matchup.home, matchup.away].filter((side): side is EspnSide => !!side),
            );
            return espnProjectionSnapshot(
              year,
              week,
              teams.map((team) => team.teamId),
              sides,
              meta.settings?.rosterSettings?.lineupSlotCounts,
              {
                useCurrentAvailability: week === projectionWeek,
                byeWeekByProTeam,
                ownership: ownership ?? (week === projectionWeek ? undefined : []),
              },
            );
          };
          return week === projectionWeek
            ? await read()
            : await cachedFutureProjection(
                {
                  provider: 'ESPN',
                  leagueId: league.leagueId,
                  providerLeagueId: league.providerLeagueId ?? league.leagueId,
                  access: access === 'public' ? 'public' : 'owner',
                  year,
                  week,
                  teams: teams.map((team) => team.teamId),
                  ownership: ownership?.map((team) => ({
                    teamId: team.teamId,
                    entries: team.rosterForCurrentScoringPeriod.entries.map((entry) => ({
                      playerId: entry.playerId ?? entry.playerPoolEntry?.player?.id,
                      lineupSlotId: entry.lineupSlotId,
                      position: entry.playerPoolEntry?.player?.defaultPositionId,
                      proTeamId: entry.playerPoolEntry?.player?.proTeamId,
                    })),
                  })),
                  settings: meta.settings,
                  byeWeekByProTeam,
                },
                read,
              );
        } catch (error) {
          logServerError('insights.espnProjections', error, 502);
          failed.push(week);
          return {
            provider: 'ESPN' as const,
            week,
            teamPoints: {},
            coveredStarters: 0,
            totalStarters: 0,
            note: 'ESPN projections could not be loaded; the forecast uses historical scoring only.',
          };
        }
      },
    );
    playoffProjection = { ...weeklyProjections[0], weekly: weeklyProjections };
    if (failed.includes(projectionWeek)) {
      partialFailures.push({
        section: 'Playoff simulation',
        message: 'Current-week ESPN projections are unavailable; historical scoring is used.',
      });
    }
    if (failed.some((week) => week !== projectionWeek))
      partialFailures.push({
        section: 'Playoff simulation',
        message: `ESPN projections are unavailable for weeks ${failed
          .filter((week) => week !== projectionWeek)
          .sort((a, b) => a - b)
          .join(', ')}; historical scoring is used for those weeks.`,
      });
  }
  const moves = espnMoves(transactions);
  return {
    draftCoverage: 'Unavailable: ESPN historical draft/ADP are not exposed by this report loader.',
    draftFormat: 'unknown',
    regularSeasonSchedule,
    forecastSchedule:
      meta.settings?.scheduleSettings?.matchupPeriodLength === 1
        ? (meta.schedule || []).flatMap((m) =>
            m.matchupPeriodId &&
            m.home &&
            m.away &&
            (!m.playoffTierType || m.playoffTierType === 'NONE')
              ? [
                  {
                    week: m.matchupPeriodId,
                    homeTeamId: String(m.home.teamId),
                    awayTeamId: String(m.away.teamId),
                  },
                ]
              : [],
          )
        : [],
    playoffProjection,
    forecastContext,
    playoffSettings,
    completedWeek,
    reportingStartWeek,
    teams,
    scores,
    moves,
    moveCoverage: {
      weeks: weeksThrough(Math.min(18, completedWeek + 1)),
      types: ['trade', 'pickup', 'drop'],
      complete: false,
      note: 'Observed provider transactions only; pre-season moves, deleted records and waiver subtype coverage are not guaranteed.',
    },
    playoffGames: espnPlayoffGames(
      meta.schedule ?? [],
      meta.settings?.scheduleSettings?.matchupPeriods,
      scores,
      completedWeek,
    ),
    results: espnResults(
      teams.map((t) => t.teamId),
      meta,
      year < defaultSeason() || meta.status.latestScoringPeriod > meta.status.finalScoringPeriod,
      (meta.schedule || []).some(
        (m) =>
          m.playoffTierType === 'WINNERS_BRACKET' &&
          [m.home, m.away].some((side) =>
            Object.keys(side?.pointsByScoringPeriod || {}).some((w) => Number(w) <= completedWeek),
          ),
      ),
    ),
    playerNames,
    playerPositions,
    rosterSnapshot,
    rosterSnapshotNote,
    draftPickTrades: 0,
    partialFailures,
    notes: [
      'ESPN projections sum the saved projections for that week’s starting lineup, excluding bench and IR. They are provider estimates, not guaranteed kickoff snapshots.',
    ],
  };
}
export async function loadInsights(
  league: League,
  year: number,
  access: EspnAccess = 'public',
  espnProvider?: EspnProvider,
  archive = false,
) {
  const source = await loadInsightsSource(league, year, access, espnProvider);
  const report = { ...calculateInsights(source), playoffSettings: source.playoffSettings };
  if (archive)
    await archivePlayoffForecast(league, year, source, report).catch((error) =>
      logServerError('insights.archivePlayoffForecast', error, 500),
    );
  return report;
}
export async function loadInsightsSource(
  league: League,
  year: number,
  access: EspnAccess = 'public',
  espnProvider?: EspnProvider,
) {
  return league.leagueType === 0
    ? loadSleeper(league, year)
    : loadEspn(league, year, access, espnProvider);
}

export function sleeperMoves(transactions: SleeperTransaction[][]) {
  const unique = [
    ...new Map(
      transactions
        .flat()
        .filter((t) => t.status === 'complete')
        .map((t) => [t.transaction_id, t]),
    ).values(),
  ];
  const moves: PlayerMove[] = unique.flatMap((t) => {
    const adds = Object.entries(t.adds || {}).map(([playerId, to]) => ({
      id: t.transaction_id,
      week: t.leg,
      timestamp: t.status_updated,
      playerId,
      to: String(to),
      from: t.drops?.[playerId] == null ? null : String(t.drops[playerId]),
      type: t.type === 'trade' ? ('trade' as const) : ('pickup' as const),
    }));
    const drops = Object.entries(t.drops || {})
      .filter(([id]) => !t.adds?.[id])
      .map(([playerId, from]) => ({
        id: t.transaction_id,
        week: t.leg,
        timestamp: t.status_updated,
        playerId,
        from: String(from),
        to: null,
        type: 'drop' as const,
      }));
    return [...adds, ...drops];
  });
  return { unique, moves };
}

export function espnMoves(transactions: EspnSnapshot[]) {
  const txs = [
    ...new Map(
      transactions
        .flatMap((d) => d.transactions || [])
        .filter((t) => t.status === 'EXECUTED')
        .map((t) => [t.id, t]),
    ).values(),
  ];
  const moves: PlayerMove[] = txs.flatMap((t) =>
    (t.items || [])
      .filter(
        (i) =>
          ['ADD', 'DROP', 'TRADE'].includes(i.type) ||
          (i.fromTeamId > 0 && i.toTeamId > 0 && i.fromTeamId !== i.toTeamId),
      )
      .map((i) => ({
        id: t.id,
        week: t.scoringPeriodId,
        timestamp: t.processDate || t.proposedDate,
        playerId: String(i.playerId),
        from: i.fromTeamId > 0 ? String(i.fromTeamId) : null,
        to: i.toTeamId > 0 ? String(i.toTeamId) : null,
        type:
          i.fromTeamId > 0 && i.toTeamId > 0 && i.fromTeamId !== i.toTeamId
            ? 'trade'
            : i.type === 'ADD'
              ? 'pickup'
              : 'drop',
      })),
  );
  return moves;
}
