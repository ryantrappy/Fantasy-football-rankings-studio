// @vitest-environment node
import axios from 'axios';
import { loadTradeReplay } from './trade-replay.server';
import EspnProvider from '../providers/espn.provider';
import SleeperProvider from '../providers/sleeper.provider';
vi.mock('axios', () => ({ default: { get: vi.fn() } }));
afterEach(() => vi.restoreAllMocks());
const teams = ['1', '2'].map((teamId) => ({
  teamId,
  teamName: teamId,
  managerName: '',
  wins: 0,
  loss: 0,
  ties: 0,
}));
const league = { leagueId: '123', leagueType: 0, leagueName: 'Test', seasonId: 2025 };

it('scores Sleeper free agents with league weights and excludes owned players and playoffs', async () => {
  vi.spyOn(SleeperProvider.prototype, 'resolveSeason').mockResolvedValue({
    league_id: '123',
    name: 'Test',
    season: '2025',
    total_rosters: 2,
    roster_positions: ['RB', 'BN'],
    scoring_settings: { rec: 0.5 },
    settings: { playoff_week_start: 2 },
  });
  vi.spyOn(SleeperProvider.prototype, 'getTeams').mockResolvedValue(teams);
  vi.spyOn(SleeperProvider.prototype, 'get').mockImplementation(async (path): Promise<any> =>
    path.includes('transactions')
      ? [
          {
            transaction_id: 't',
            status: 'complete',
            type: 'trade',
            leg: 1,
            status_updated: 123,
            adds: { a: 1 },
            drops: { a: 2 },
          },
        ]
      : [
          { matchup_id: 1, roster_id: 1, points: 10, players: ['a'], players_points: { a: 10 } },
          { matchup_id: 1, roster_id: 2, points: 5, players: ['b'], players_points: { b: 5 } },
        ],
  );
  vi.mocked(axios.get).mockImplementation(async (url): Promise<any> => ({
    data: url.includes('state')
      ? { season: '2026' }
      : url.includes('players')
        ? Object.fromEntries(['a', 'b', 'c'].map((id) => [id, { position: 'RB' }]))
        : ['a', 'b', 'c'].map((player_id) => ({
            player_id,
            stats: { rec: url.includes('projections') ? 6 : 4 },
          })),
  }));
  const result = await loadTradeReplay(league, 2025, 'public');
  expect(result.moves[0]).toMatchObject({ from: '2', to: '1', playerId: 'a' });
  expect(result.weeks).toHaveLength(1);
  expect(result.weeks[0].players).toMatchObject([
    { id: 'a', team: '1', actual: 10, projected: 3 },
    { id: 'b', team: '2', actual: 5 },
    { id: 'c', team: null, actual: 2, eligible: ['RB'] },
  ]);
});

it('checks ESPN pool ownership against the historical boxscore including IR and reads weekly applied totals', async () => {
  vi.spyOn(EspnProvider.prototype, 'getTeams').mockResolvedValue(teams);
  const player = (id: number) => ({
    player: {
      id,
      defaultPositionId: 2,
      stats: [0, 1].map((statSourceId) => ({
        statSourceId,
        seasonId: 2025,
        scoringPeriodId: 1,
        statSplitTypeId: 1,
        appliedTotal: 10 + statSourceId,
      })),
    },
  });
  const side = (teamId: number) => ({
    teamId,
    pointsByScoringPeriod: { 1: 10 },
    rosterForCurrentScoringPeriod: {
      entries: [{ lineupSlotId: teamId === 1 ? 21 : 20, playerPoolEntry: player(teamId) }],
    },
  });
  const schedule = [{ matchupPeriodId: 1, home: side(1), away: side(2) }];
  vi.spyOn(EspnProvider.prototype, 'get').mockImplementation(
    async (_id, _year, views): Promise<any> => {
      if (views.includes('mSettings'))
        return {
          id: 123,
          schedule,
          status: { latestScoringPeriod: 2, finalScoringPeriod: 17 },
          settings: {
            scheduleSettings: { matchupPeriodLength: 1, matchupPeriodCount: 14 },
            rosterSettings: { lineupSlotCounts: { 2: 1, 20: 1 } },
          },
        };
      if (views.includes('mTransactions2'))
        return {
          id: 123,
          transactions: [
            {
              id: 't',
              status: 'EXECUTED',
              scoringPeriodId: 1,
              items: [{ fromTeamId: 1, toTeamId: 2, playerId: 2, type: 'TRADE' }],
            },
          ],
        };
      if (views.includes('kona_player_info'))
        return { id: 123, players: [player(1), player(2), player(3)] };
      return { id: 123, schedule };
    },
  );
  const result = await loadTradeReplay({ ...league, leagueType: 1 }, 2025, 'public');
  expect(result.weeks[0].players).toMatchObject([
    { id: '1', team: '1', eligible: [] },
    { id: '2', team: '2', actual: 10, projected: 11 },
    { id: '3', team: null, actual: 10 },
  ]);
});
