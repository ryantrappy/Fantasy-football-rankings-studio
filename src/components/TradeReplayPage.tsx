import { useEffect, useState } from 'react';
import { useApi } from '../auth/session';
import { errorMessage } from '../api/client';
import { readStudioSelection, type StudioSearch } from '../studio-selection';
import type { League } from '../types';
import { pickKey, replayTrades, simulateTrades, type ReplaySeason } from '../trade-replay';
import { PageHeading } from './PageHeading';
import './trade-replay.css';

const points = (n: number | null) => (n === null ? '—' : n.toFixed(2));
const record = (r: { wins: number; losses: number; ties: number }) =>
  [r.wins, r.losses, r.ties].join('–');

export function ReplayReport({ season }: { season: ReplaySeason }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const trades = replayTrades(season);
  const names = new Map(season.weeks.flatMap((w) => w.players.map((p) => [p.id, p.name] as const)));
  const { records, games } = simulateTrades(season, selected, picks);
  const changed = records.filter((r) => record(r.before) !== record(r.after));
  const skipped = games.filter((g) => !g.complete).length;
  function select(ids: string[]) {
    setSelected(ids);
    setPicks({});
  }
  return (
    <>
      <section className="replay-card">
        <div className="replay-bar">
          <h2>Trades to undo</h2>
          <button disabled={!selected.length} onClick={() => select([])}>
            Clear selection
          </button>
        </div>
        {!trades.length && <p>No player trades found in the available weeks.</p>}
        <div className="replay-choices">
          {trades.map((group) => {
            const { id, week } = group[0];
            return (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={selected.includes(id)}
                  onChange={(e) =>
                    select(e.target.checked ? [...selected, id] : selected.filter((x) => x !== id))
                  }
                />
                <span>
                  <strong>Week {week}</strong>
                  {group.map((m) => (
                    <span key={m.playerId}>
                      {season.teams[m.from!]} sent <b>{names.get(m.playerId) ?? m.playerId}</b> to{' '}
                      {season.teams[m.to!]}
                    </span>
                  ))}
                </span>
              </label>
            );
          })}
        </div>
        <details>
          <summary>How the replay works</summary>
          <p>
            Only teams with changed rosters get new starters. We maximize projected points, then
            count actual points. A later move for the same player ends the reversal unless you undo
            that trade too.
          </p>
          <p>
            Empty slots use the highest-scoring eligible free agents in hindsight, once per week in
            team ID order. Change a pickup inside its matchup. Changing trades resets pickups.
          </p>
          <p>
            Regular-season head-to-head games only. Picks, median games and hypothetical follow-up
            moves are excluded. Coaching changes and hindsight pickups can also change results.
          </p>
        </details>
        {season.notes.map((note) => (
          <p className="replay-warning" key={note}>
            {note}
          </p>
        ))}
      </section>
      {!selected.length ? (
        trades.length > 0 && <p>Select one or more trades to compare records.</p>
      ) : (
        <>
          <section className="replay-card">
            <h2 aria-live="polite">
              {changed.length} records changed · {games.filter((g) => g.flipped).length} of{' '}
              {games.length - skipped} replayed games changed outcome
            </h2>
            {!games.length && <p>No available matchup has a changed roster for this selection.</p>}
            {skipped > 0 && (
              <p className="replay-warning">
                {skipped} incomplete matchups excluded from both records. Check the lineups below.
              </p>
            )}
            <table>
              <thead>
                <tr>
                  <th>Team</th>
                  <th>Actual</th>
                  <th>Replay</th>
                  <th>Point change</th>
                </tr>
              </thead>
              <tbody>
                {[...changed, ...records.filter((r) => !changed.includes(r))].map((r) => (
                  <tr key={r.team} className={changed.includes(r) ? 'replay-changed' : ''}>
                    <th scope="row">{season.teams[r.team]}</th>
                    <td>{record(r.before)}</td>
                    <td>{record(r.after)}</td>
                    <td>
                      {r.points > 0 ? '+' : ''}
                      {points(r.points)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          {games.length > 0 && (
            <section className="replay-card">
              <h2>Matchup breakdown</h2>
              {games.map((g) => (
                <details key={g.week + '-' + g.sides[0].team}>
                  <summary>
                    Week {g.week} ·{' '}
                    {g.complete ? (g.flipped ? 'Result changed' : 'Same result') : 'Incomplete'}
                    {g.sides.some((s) => s.lineup?.starters.some((p) => p?.team === null)) &&
                      ' · Free agent'}
                    {g.sides.map((s) => (
                      <span className="replay-bar" key={s.team}>
                        {season.teams[s.team]}{' '}
                        <span>
                          {points(s.before)} → {points(s.after)}
                        </span>
                      </span>
                    ))}
                  </summary>
                  {g.sides.map(
                    (s) =>
                      s.lineup && (
                        <table key={s.team}>
                          <caption>
                            {season.teams[s.team]}
                            {s.lineup.withTrades !== null && (
                              <small>
                                With trades, the same projection rule would have scored{' '}
                                {points(s.lineup.withTrades)}.
                              </small>
                            )}
                          </caption>
                          <thead>
                            <tr>
                              <th>Slot</th>
                              <th>Starter</th>
                              <th>Proj.</th>
                              <th>Actual</th>
                            </tr>
                          </thead>
                          <tbody>
                            {s.lineup.starters.map((p, i) => {
                              const slot = g.slots[i],
                                key = pickKey(g.week, s.team, i);
                              return (
                                <tr key={i}>
                                  <td>{slot}</td>
                                  <td>
                                    <span>{p?.name ?? 'No eligible player'}</span>
                                    {p?.team === null && (
                                      <select
                                        aria-label={`Week ${g.week} ${season.teams[s.team]} ${slot} free agent for slot ${i + 1}`}
                                        value={picks[key] ?? ''}
                                        onChange={(e) =>
                                          setPicks({ ...picks, [key]: e.target.value })
                                        }
                                      >
                                        <option value="">Auto · Best available</option>
                                        {g.pool
                                          .filter(
                                            (candidate) =>
                                              candidate.eligible.includes(slot) &&
                                              (candidate.id === picks[key] ||
                                                !Object.values(g.picks).includes(candidate.id)),
                                          )
                                          .map((candidate) => (
                                            <option key={candidate.id} value={candidate.id}>
                                              {candidate.name} · {points(candidate.actual)}
                                            </option>
                                          ))}
                                      </select>
                                    )}
                                  </td>
                                  <td>{points(p?.projected ?? null)}</td>
                                  <td>{points(p?.actual ?? null)}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      ),
                  )}
                </details>
              ))}
            </section>
          )}
        </>
      )}
    </>
  );
}

export function TradeReplayPage({
  search,
  onContextChange,
}: {
  search: StudioSearch;
  onContextChange: (context: { leagueId: string; year: number }) => void;
}) {
  const api = useApi();
  const [leagues, setLeagues] = useState<League[]>([]);
  const [years, setYears] = useState<number[]>([]);
  const [data, setData] = useState<ReplaySeason>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const { leagueId, year } = search;
  useEffect(() => {
    let active = true;
    async function load() {
      const rows = await api.listLeagues();
      if (!active) return;
      setLeagues(rows);
      const pref = leagueId ? search : readStudioSelection(api.subject);
      const league = rows.find((l) => l.leagueId === pref?.leagueId) ?? rows[0];
      if (!league) {
        setError('Add a league to replay trades.');
        return;
      }
      const context = await api.getLeagueSeasons(league.leagueId);
      if (!active) return;
      if (!context.years.length) {
        setError('No seasons available for this league.');
        return;
      }
      setYears(context.years);
      if (league.leagueId !== leagueId || !year || !context.years.includes(year)) {
        onContextChange({
          leagueId: league.leagueId,
          year: pref?.year && context.years.includes(pref.year) ? pref.year : context.activeSeason,
        });
        return;
      }
      const season = await api.getTradeReplay(leagueId, year, retry > 0);
      if (active) setData(season);
    }
    void load().catch((e) => {
      if (active) setError(errorMessage(e));
    });
    return () => {
      active = false;
    };
    // Route is keyed by account and season. Navigation callback identity changes on render.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [api, leagueId, year, retry]);
  return (
    <div className="trade-replay">
      <PageHeading
        eyebrow="Other tools"
        title="Trade replay"
        description="What if you’d kept those players? Undo trades to see which games would have gone the other way."
      />
      <section className="replay-card replay-bar">
        {leagues.length > 0 && (
          <label>
            League
            <select
              value={leagueId ?? ''}
              onChange={(e) => {
                const l = leagues.find((l) => l.leagueId === e.target.value)!;
                onContextChange({ leagueId: l.leagueId, year: l.seasonId });
              }}
            >
              {leagues.map((l) => (
                <option key={l.leagueId} value={l.leagueId}>
                  {l.leagueName}
                </option>
              ))}
            </select>
          </label>
        )}
        {leagueId && years.length > 0 && (
          <label>
            Season
            <select
              value={year}
              onChange={(e) => onContextChange({ leagueId, year: Number(e.target.value) })}
            >
              {years.map((y) => (
                <option key={y}>{y}</option>
              ))}
            </select>
          </label>
        )}
        <button
          disabled={!data && !error}
          onClick={() => {
            setData(undefined);
            setError('');
            setRetry(retry + 1);
          }}
        >
          Refresh
        </button>
      </section>
      {error ? (
        <p role="alert">{error}</p>
      ) : data ? (
        <ReplayReport season={data} />
      ) : (
        <output>Loading weekly rosters, projections and scores…</output>
      )}
    </div>
  );
}
