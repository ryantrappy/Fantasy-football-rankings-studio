import { fireEvent, render, screen } from '@testing-library/react';
import { ReplayReport } from './TradeReplayPage';
import { pickKey, simulateTrades, type ReplaySeason, type ReplayPlayer } from '../trade-replay';

function player(
  id: string,
  team: string | null,
  projected: number,
  actual: number,
  eligible = ['RB'],
): ReplayPlayer {
  return { id, name: id, team, projected, actual, eligible };
}
function fixture(): ReplaySeason {
  return {
    teams: { a: 'Alphas', b: 'Bears', c: 'Cats', d: 'Dogs' },
    notes: [],
    moves: [
      { id: 't', playerId: 'Pat', from: 'a', to: 'b', type: 'trade', week: 2, timestamp: 20 },
    ],
    weeks: [1, 2].map((week) => ({
      week,
      slots: ['RB'],
      games: [
        { home: 'a', away: 'c' },
        { home: 'b', away: 'd' },
      ],
      scores: { a: 10, b: 30, c: 15, d: 20 },
      players: [
        player('Pat', 'b', 12, 30),
        player('Bench', 'a', 9, 40),
        player('Top', null, 2, 22),
        player('Next', null, 17, 20),
      ],
    })),
  };
}
it('replays the trade, overrides one weekly pickup, then clears the scenario', () => {
  render(<ReplayReport season={fixture()} />);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.getByText(/2 records changed/)).toBeInTheDocument();
  const summary = screen.getByText(/Week 2 · Same result/);
  fireEvent.click(summary);
  const select = screen.getByRole('combobox', { name: /Bears RB free agent/ });
  fireEvent.change(select, { target: { value: 'Next' } });
  expect(screen.getByText(/4 records changed/)).toBeInTheDocument();
  expect(screen.getAllByText('1–0–1')).toHaveLength(1);
  fireEvent.change(select, { target: { value: '' } });
  expect(screen.getByText(/2 records changed/)).toBeInTheDocument();
  fireEvent.click(screen.getByText('Clear selection'));
  expect(screen.queryByText(/records changed/)).toBeNull();
});
it('uses projections across flex slots, scores actuals and preserves earlier games and opponent scores', () => {
  const season = fixture(),
    w = season.weeks[1];
  w.slots = ['FLEX', 'RB'];
  w.players[0].eligible = ['FLEX', 'RB'];
  w.players.push(player('Receiver', 'a', 11, -2, ['FLEX']), player('Backup', 'b', 1, 3, ['FLEX']));
  const { games, records } = simulateTrades(season, ['t']);
  expect(games).toHaveLength(2);
  expect(games[0].sides.map((s) => s.after)).toEqual([28, 15]);
  expect(games[1].sides[0].after).toBe(25);
  expect(games[1].sides[0].lineup?.withTrades).toBe(33);
  expect(records.find((r) => r.team === 'c')).toMatchObject({
    before: { wins: 2 },
    after: { wins: 1, losses: 1 },
  });
});
it('follows selected chains and stops at later real moves', () => {
  const season = fixture();
  season.moves.push({ ...season.moves[0], id: 'u', from: 'b', to: 'c', timestamp: 21 });
  season.weeks[1].players[0].team = 'c';
  expect(simulateTrades(season, ['t']).games).toEqual([]);
  const result = simulateTrades(season, ['t', 'u']);
  expect(result.games[0].sides.map((s) => s.after)).toEqual([30, 22]);
  season.moves.push({
    ...season.moves[0],
    id: 'drop',
    type: 'drop',
    from: 'c',
    to: null,
    timestamp: 22,
  });
  expect(simulateTrades(season, ['t', 'u']).games).toEqual([]);
});
it('reserves a manual free agent once and excludes incomplete games from both records', () => {
  const season = fixture();
  season.weeks[1].slots = ['RB', 'RB'];
  season.weeks[1].players = season.weeks[1].players.filter((p) => p.id !== 'Bench');
  const { games, records } = simulateTrades(season, ['t'], { [pickKey(2, 'b', 0)]: 'Top' });
  expect(games[0].sides[0].after).toBe(50);
  expect(games[1].complete).toBe(false);
  expect(records[1]).toMatchObject({ before: { wins: 1 }, after: { wins: 1 } });
});
