import { createServerFn } from '@tanstack/react-start';
import {
  getRequestHeader,
  setResponseHeader,
  setResponseStatus,
} from '@tanstack/react-start/server';
import { execute, operations } from '../server/operations.server';
import type { League, WeeklyRanking } from '../types';

async function run<T>(operation: string, action: (owner: string) => Promise<T>) {
  setResponseHeader('Cache-Control', 'no-store');
  const result = await execute(getRequestHeader('Authorization'), action, operation);
  if (!result.ok) setResponseStatus(result.error.status);
  return result;
}
// The input validator preserves type inference; runtime schemas run after authentication in operations.
export const listLeagues = createServerFn({ method: 'GET' }).handler(() =>
  run('listLeagues', operations.listLeagues),
);
export const getLiveMatchups = createServerFn({ method: 'GET' }).handler(() =>
  run('getLiveMatchups', operations.getLiveMatchups),
);
export const getLiveLeague = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string }) => data)
  .handler(({ data }) => run('getLiveLeague', (owner) => operations.getLiveLeague(owner, data)));
export const createLeague = createServerFn({ method: 'POST' })
  .validator((data: Omit<League, '_id'>) => data)
  .handler(({ data }) => run('createLeague', (owner) => operations.createLeague(owner, data)));
export const getLeague = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string }) => data)
  .handler(({ data }) => run('getLeague', (owner) => operations.getLeague(owner, data)));
export const getLeagueInfo = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string; year: number }) => data)
  .handler(({ data }) => run('getLeagueInfo', (owner) => operations.getLeagueInfo(owner, data)));
export const getTeams = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string; year: number; week: number }) => data)
  .handler(({ data }) => run('getTeams', (owner) => operations.getTeams(owner, data)));
export const getMatchups = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string; year: number; week: number }) => data)
  .handler(({ data }) => run('getMatchups', (owner) => operations.getMatchups(owner, data)));
export const getRankings = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string }) => data)
  .handler(({ data }) => run('getRankings', (owner) => operations.getRankings(owner, data)));
export const getRanking = createServerFn({ method: 'GET' })
  .validator((data: { id: string }) => data)
  .handler(({ data }) => run('getRanking', (owner) => operations.getRanking(owner, data)));
export const saveRanking = createServerFn({ method: 'POST' })
  .validator((data: WeeklyRanking) => data)
  .handler(({ data }) => run('saveRanking', (owner) => operations.saveRanking(owner, data)));
export const updateRankingByWeek = createServerFn({ method: 'POST' })
  .validator(
    (data: { leagueId: string; year: number; week: number; ranking: WeeklyRanking }) => data,
  )
  .handler(({ data }) =>
    run('updateRankingByWeek', (owner) => operations.updateRankingByWeek(owner, data)),
  );

export const getInsights = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string; year: number }) => data)
  .handler(({ data }) => run('getInsights', (owner) => operations.getInsights(owner, data)));

export const getLeagueSeasons = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string }) => data)
  .handler(({ data }) =>
    run('getLeagueSeasons', (owner) => operations.getLeagueSeasons(owner, data)),
  );

export const getTradeReplay = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string; year: number }) => data)
  .handler(({ data }) => run('getTradeReplay', (owner) => operations.getTradeReplay(owner, data)));

export const getEspnCredentialStatus = createServerFn({ method: 'GET' }).handler(() =>
  run('getEspnCredentialStatus', operations.getEspnCredentialStatus),
);
export const saveEspnCredentials = createServerFn({ method: 'POST' })
  .validator((data: import('../espn-credentials').EspnCredentials) => data)
  .handler(({ data }) =>
    run('saveEspnCredentials', (owner) => operations.saveEspnCredentials(owner, data)),
  );
export const removeEspnCredentials = createServerFn({ method: 'POST' }).handler(() =>
  run('removeEspnCredentials', operations.removeEspnCredentials),
);
export const skipEspnSetup = createServerFn({ method: 'POST' }).handler(() =>
  run('skipEspnSetup', operations.skipEspnSetup),
);

export const getRankingRevisions = createServerFn({ method: 'GET' })
  .validator((data: { id: string; before?: number }) => data)
  .handler(({ data }) =>
    run('getRankingRevisions', (owner) => operations.getRankingRevisions(owner, data)),
  );
export const restoreRankingRevision = createServerFn({ method: 'POST' })
  .validator((data: { id: string; revision: number; expectedRevision: number }) => data)
  .handler(({ data }) =>
    run('restoreRankingRevision', (owner) => operations.restoreRankingRevision(owner, data)),
  );

export const getReportSharing = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string }) => data)
  .handler(({ data }) =>
    run('getReportSharing', (owner) => operations.getReportSharing(owner, data)),
  );
export const setReportSharing = createServerFn({ method: 'POST' })
  .validator((data: { leagueId: string; enabled: boolean }) => data)
  .handler(({ data }) =>
    run('setReportSharing', (owner) => operations.setReportSharing(owner, data)),
  );

export const listArchivedLeagues = createServerFn({ method: 'GET' }).handler(() =>
  run('listArchivedLeagues', operations.listArchivedLeagues),
);
export const setLeagueArchived = createServerFn({ method: 'POST' })
  .validator((data: { leagueId: string; archived: boolean }) => data)
  .handler(({ data }) =>
    run('setLeagueArchived', (owner) => operations.setLeagueArchived(owner, data)),
  );
export const renameLeague = createServerFn({ method: 'POST' })
  .validator((data: { leagueId: string; leagueName: string }) => data)
  .handler(({ data }) => run('renameLeague', (owner) => operations.renameLeague(owner, data)));
export const updateLeagueProviderId = createServerFn({ method: 'POST' })
  .validator((data: { leagueId: string; providerLeagueId: string }) => data)
  .handler(({ data }) =>
    run('updateLeagueProviderId', (owner) => operations.updateLeagueProviderId(owner, data)),
  );
export const deleteLeague = createServerFn({ method: 'POST' })
  .validator((data: { leagueId: string }) => data)
  .handler(({ data }) => run('deleteLeague', (owner) => operations.deleteLeague(owner, data)));

export const getManagedTeam = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string; year: number }) => data)
  .handler(({ data }) => run('getManagedTeam', (owner) => operations.getManagedTeam(owner, data)));
export const setManagedTeam = createServerFn({ method: 'POST' })
  .validator((data: { leagueId: string; year: number; teamId: string | null }) => data)
  .handler(({ data }) => run('setManagedTeam', (owner) => operations.setManagedTeam(owner, data)));

export const listDeletingLeagues = createServerFn({ method: 'GET' }).handler(() =>
  run('listDeletingLeagues', operations.listDeletingLeagues),
);

export const getWaiverPool = createServerFn({ method: 'GET' })
  .validator((data: { leagueId: string; year: number }) => data)
  .handler(({ data }) => run('getWaiverPool', (owner) => operations.getWaiverPool(owner, data)));
