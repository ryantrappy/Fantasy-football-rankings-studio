import '@tanstack/react-start/server-only';
import axios from 'axios';
import { loadWaiverPool } from './waivers.server';
import { getNflState, defaultNflWeek } from './nfl-week.server';
import * as credentials from './espn-credentials.server';
import * as aiCredentials from './ai-credentials.server';
import { logServerError } from './logging.server';
import { discoverSeasons } from './insights/seasons.server';
import { loadTradeReplay } from './insights/trade-replay.server';
import { loadInsights } from './insights/load.server';
import { loadLiveLeague } from './live-matchups.server';
import { z } from 'zod';
import type { League, WeeklyRanking } from '../types';
import { connectDatabase } from './database.server';
import { verifyAuthorization } from './auth.server';
import HttpException from './exceptions/HttpException';
import LeaguesService from './services/leagues.service';
import RankingsService from './services/rankings.service';
import {
  leagueSchema,
  leagueIdSchema,
  seasonSchema,
  weekSchema,
  objectIdSchema,
  rankingSchema,
  updateWeekSchema,
} from './validation';

const leagues = new LeaguesService();
const rankings = new RankingsService();
// Select only public fields; Mongoose documents, owner subjects and internal metadata never cross RPC.
function publicLeague(value: League): League {
  return {
    ...((value as League & { deleted?: boolean }).deleted ? { deleting: true } : {}),
    _id: String(value._id),
    leagueId: value.leagueId,
    ...(value.providerLeagueId ? { providerLeagueId: value.providerLeagueId } : {}),
    leagueName: value.leagueName,
    leagueType: value.leagueType,
    seasonId: value.seasonId,
  };
}
function publicRanking(value: WeeklyRanking): WeeklyRanking {
  return {
    revision: value.revision ?? 0,
    _id: String(value._id),
    leagueId: value.leagueId,
    rankingsTitle: value.rankingsTitle,
    introduction: value.introduction,
    week: value.week,
    year: value.year,
    teams: value.teams.map((team) => ({
      teamId: team.teamId,
      teamName: team.teamName,
      managerName: team.managerName,
      wins: team.wins,
      loss: team.loss,
      ties: team.ties,
      description: team.description,
      position: team.position,
    })),
  };
}
export type OperationResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { status: number; message: string } };
export async function execute<T>(
  authorization: string | undefined,
  action: (owner: string) => Promise<T>,
  operation = 'private.serverCall',
): Promise<OperationResult<T>> {
  return executePublic(async () => {
    const owner = await verifyAuthorization(authorization);
    await connectDatabase();
    return action(owner);
  }, operation);
}
// Shared error envelope; only explicitly public read operations use this without auth.
export async function executePublic<T>(
  action: () => Promise<T>,
  operation = 'public.serverCall',
): Promise<OperationResult<T>> {
  try {
    return { ok: true, data: await action() };
  } catch (error) {
    let status = 500,
      message = 'The server could not complete this request. Please try again.';
    if (error instanceof HttpException) {
      status = error.status;
      message = error.message;
    } else if (error instanceof z.ZodError) {
      status = 400;
      message = 'The submitted data is invalid. Check IDs, season, week, and ranking fields.';
    } else if (axios.isAxiosError(error)) {
      status = error.response?.status === 404 ? 404 : 502;
      message =
        'The league provider could not be reached. Check the league, season, and privacy settings.';
    } else if (typeof error === 'object' && error && 'code' in error && error.code === 11000) {
      status = 409;
      message = 'This league or weekly ranking already exists.';
    }
    logServerError(operation, error, status);
    return { ok: false, error: { status, message } };
  }
}
export const operations = {
  getWaiverPool: async (owner: string, input: unknown) => {
    const data = seasonSchema.parse(input);
    const league = await leagues.getLeagueById(data.leagueId, owner);
    const choice = await leagues.managedTeamSelection(data.leagueId, data.year, owner);
    if (!choice.teamId)
      throw new HttpException(409, 'Select your managed team for this season first.');
    return loadWaiverPool(
      { ...league, seasonId: data.year },
      choice.teamId,
      await leagues.espnAccess(league, owner),
    );
  },
  getManagedTeam: async (owner: string, input: unknown) => {
    const data = seasonSchema.parse(input);
    return leagues.managedTeamSelection(data.leagueId, data.year, owner);
  },
  setManagedTeam: async (owner: string, input: unknown) => {
    const data = seasonSchema
      .extend({
        teamId: z
          .string()
          .regex(/^\d{1,30}$/)
          .nullable(),
      })
      .parse(input);
    return leagues.setManagedTeam(data.leagueId, data.year, data.teamId, owner);
  },
  getLiveMatchups: async (owner: string) => {
    const saved = await leagues.listLeagues(owner);
    return Promise.all(
      saved.map(async (league) => {
        try {
          return await loadLiveLeague(league, await leagues.espnAccess(league, owner));
        } catch (error) {
          logServerError('liveMatchups.league', error, 502);
          return {
            leagueId: league.leagueId,
            leagueName: league.leagueName || `League ${league.leagueId}`,
            provider: league.leagueType === 1 ? ('ESPN' as const) : ('Sleeper' as const),
            season: league.seasonId,
            week: 1,
            matchups: [],
            error: 'Live scores are unavailable for this league right now.',
          };
        }
      }),
    );
  },
  listDeletingLeagues: async (owner: string) =>
    (await leagues.listDeleting(owner)).map(publicLeague),
  getLiveLeague: async (owner: string, input: unknown) => {
    const { leagueId } = leagueIdSchema.parse(input);
    const league = await leagues.getLeagueById(leagueId, owner);
    try {
      return await loadLiveLeague(league, await leagues.espnAccess(league, owner));
    } catch (error) {
      logServerError('liveMatchups.league', error, 502);
      return {
        leagueId: league.leagueId,
        leagueName: league.leagueName || `League ${league.leagueId}`,
        provider: league.leagueType === 1 ? ('ESPN' as const) : ('Sleeper' as const),
        season: league.seasonId,
        week: 1,
        matchups: [],
        error: 'Live scores are unavailable for this league right now.',
      };
    }
  },
  listArchivedLeagues: async (owner: string) =>
    (await leagues.listLeagues(owner, true)).map(publicLeague),
  setLeagueArchived: async (owner: string, input: unknown) => {
    const data = leagueIdSchema.extend({ archived: z.boolean() }).parse(input);
    await leagues.setArchived(data.leagueId, data.archived, owner);
  },
  renameLeague: async (owner: string, input: unknown) => {
    const data = leagueIdSchema
      .extend({ leagueName: z.string().trim().min(1).max(120) })
      .parse(input);
    return publicLeague(await leagues.rename(data.leagueId, data.leagueName, owner));
  },
  updateLeagueProviderId: async (owner: string, input: unknown) => {
    const data = leagueIdSchema.extend({ providerLeagueId: z.string() }).parse(input);
    return publicLeague(
      await leagues.updateProviderLeagueId(data.leagueId, data.providerLeagueId, owner),
    );
  },
  deleteLeague: async (owner: string, input: unknown) => {
    const { leagueId } = leagueIdSchema.parse(input);
    await leagues.deleteLeague(leagueId, owner);
  },
  getReportSharing: async (owner: string, input: unknown) =>
    (await leagues.getLeagueById(leagueIdSchema.parse(input).leagueId, owner)).publicReports !==
    false,
  setReportSharing: async (owner: string, input: unknown) => {
    const data = leagueIdSchema.extend({ enabled: z.boolean() }).parse(input);
    return leagues.setReportSharing(data.leagueId, data.enabled, owner);
  },
  getRankingRevisions: async (owner: string, input: unknown) => {
    const data = objectIdSchema
      .extend({ before: z.number().int().nonnegative().optional() })
      .parse(input);
    return (await rankings.getRevisions(data.id, owner, data.before)).map((entry) => ({
      savedAt: entry.savedAt,
      ranking: publicRanking(entry.ranking),
    }));
  },
  restoreRankingRevision: async (owner: string, input: unknown) => {
    const data = objectIdSchema
      .extend({
        revision: z.number().int().nonnegative(),
        expectedRevision: z.number().int().nonnegative(),
      })
      .parse(input);
    return publicRanking(
      await rankings.restoreRevision(data.id, data.revision, data.expectedRevision, owner),
    );
  },
  getEspnCredentialStatus: credentials.getEspnCredentialStatus,
  saveEspnCredentials: credentials.saveEspnCredentials,
  removeEspnCredentials: credentials.removeEspnCredentials,
  skipEspnSetup: credentials.skipEspnSetup,
  getAiCredentialStatus: aiCredentials.getAiCredentialStatus,
  saveAiCredential: aiCredentials.saveAiCredential,
  removeAiCredential: aiCredentials.removeAiCredential,
  getLeagueSeasons: async (owner: string, input: unknown) => {
    const { leagueId } = leagueIdSchema.parse(input);
    const league = await leagues.getLeagueById(leagueId, owner);
    return discoverSeasons(league, await leagues.espnAccess(league, owner));
  },
  getTradeReplay: async (owner: string, input: unknown) => {
    const { leagueId, year } = seasonSchema.parse(input);
    const league = await leagues.getLeagueById(leagueId, owner);
    return loadTradeReplay(league, year, await leagues.espnAccess(league, owner));
  },
  getInsights: async (owner: string, input: unknown) => {
    const data = seasonSchema.parse(input);
    const league = await leagues.getLeagueById(data.leagueId, owner);
    return loadInsights(
      league,
      data.year,
      await leagues.espnAccess(league, owner),
      undefined,
      true,
    );
  },
  listLeagues: async (owner: string) => (await leagues.listLeagues(owner)).map(publicLeague),
  createLeague: async (owner: string, input: unknown) =>
    publicLeague(await leagues.createNewLeague(leagueSchema.parse(input), owner)),
  getLeague: async (owner: string, input: unknown) =>
    publicLeague(await leagues.getLeagueById(leagueIdSchema.parse(input).leagueId, owner)),
  getLeagueInfo: async (owner: string, input: unknown) => {
    const data = seasonSchema.parse(input);
    const info = await leagues.getLeagueInfo(data.leagueId, data.year, owner);
    return {
      ...publicLeague(info),
      ...defaultNflWeek(info, await getNflState().catch(() => undefined)),
      teamCount: info.teamCount,
      maxWeek: info.maxWeek,
      validWeeks: info.validWeeks,
      scheduleNote: info.scheduleNote,
    };
  },
  getTeams: async (owner: string, input: unknown) => {
    const data = weekSchema.parse(input);
    return leagues.getTeams(data.leagueId, data.year, data.week, owner);
  },
  getMatchups: async (owner: string, input: unknown) => {
    const data = weekSchema.parse(input);
    return leagues.getMatchups(data.leagueId, data.year, data.week, owner);
  },
  getRankings: async (owner: string, input: unknown) =>
    (await rankings.getByLeagueId(leagueIdSchema.parse(input).leagueId, owner)).map(publicRanking),
  getRanking: async (owner: string, input: unknown) =>
    publicRanking(await rankings.getRankingById(objectIdSchema.parse(input).id, owner)),
  saveRanking: async (owner: string, input: unknown) => {
    const data = rankingSchema.parse(input);
    return publicRanking(
      data._id
        ? await rankings.updateRanking(data._id, data, owner)
        : await rankings.createNewRanking(data, owner),
    );
  },
  updateRankingByWeek: async (owner: string, input: unknown) => {
    const data = updateWeekSchema.parse(input);
    return publicRanking(
      await rankings.updateRankingByWeek(data.leagueId, data.week, data.year, data.ranking, owner),
    );
  },
};
