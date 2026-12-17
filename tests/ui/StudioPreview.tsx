import { useState } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { AppShell } from '../../src/components/AppShell';
import { WeeklyOverviewPage } from '../../src/components/WeeklyOverviewPage';
import { RankingEditor } from '../../src/components/RankingEditor';
import { InsightsPage } from '../../src/components/InsightsPage';
import { HistoryPage } from '../../src/components/HistoryPage';
import { ProfilePage } from '../../src/components/ProfilePage';
import { ManageLeagues } from '../../src/components/ManageLeagues';
import { TradeReplayPage } from '../../src/components/TradeReplayPage';
import { CreateLeague } from '../../src/components/CreateLeague';
import { PlayerProfilesPage } from '../../src/components/PlayerProfilesPage';
import { TradeAnalyzerPage } from '../../src/components/TradeAnalyzerPage';
import { OtherToolsPage } from '../../src/components/OtherToolsPage';
import { EspnSetup } from '../../src/components/EspnSetup';
import { afterPreviewData } from './loading-data';
import { ApiContext, SessionContext } from '../../src/auth/session';
import { InsightsAccess } from '../../src/auth/InsightsAccess';
import type { PublicInsightsApi } from '../../src/api/public-insights';
import type { SeasonInsights } from '../../src/insights';
import { league, ranking, playoffData, api as editorApi } from './fixture';

const data: SeasonInsights = {
  ...playoffData,
  generatedAt: '2026-10-04T00:00:00Z',
  teams: playoffData.teams.map((team, index) => ({
    ...team,
    managerKey: team.teamId,
    weeks: 4,
    total: 420 + index * 15,
    average: 105 + index * 4,
    best: 135,
    projectedWeeks: 0,
    projectionDelta: null,
    beatProjection: 0,
    aboveMedian: 2,
    actualWins: 0,
    actualLosses: 0,
    medianWins: 0,
    medianLosses: 0,
    combinedWins: 0,
    combinedLosses: 0,
    bestLineupPoints: 0,
    lineupWeeks: 0,
    correctStarts: 0,
    lineupSlots: 0,
    tradeCount: 0,
    receivedPoints: 0,
    sentPoints: 0,
    netTradePoints: null,
    tradeStarts: 0,
  })),
};
const profile = {
  userId: 'demo-owner',
  name: 'Demo Manager',
  nickname: 'Sunday commissioner',
  email: 'manager@example.test',
  emailVerified: true,
};
let writingInstructions = { instructions: '' };
const accountApi = {
  getProfile: async () => afterPreviewData(profile),
  updateProfile: async (value: { name: string; nickname: string }) => ({ ...profile, ...value }),
  writing: {
    instructions: async () => writingInstructions,
    saveInstructions: async (value: { instructions: string }) => {
      writingInstructions = value;
      return writingInstructions;
    },
    providers: async () => [
      {
        id: 'codex' as const,
        installed: true,
        enabled: true,
        status: 'ready' as const,
        serverStatus: 'ready' as const,
        credentialSource: 'server-account' as const,
      },
    ],
  },
  getAiCredentialStatus: async () => ({ codexConfigured: false, claudeConfigured: false }),
  saveAiCredential: async () => ({ codexConfigured: false, claudeConfigured: false }),
  removeAiCredential: async () => ({ codexConfigured: false, claudeConfigured: false }),
};
let writingConsent = { codex: false, claude: false };
const appApi = {
  subject: 'studio-preview-owner',
  writing: {
    ...accountApi.writing,
    consent: async () => writingConsent,
    saveConsent: async ({
      provider,
      approved,
    }: {
      provider: 'codex' | 'claude';
      approved: boolean;
    }) => {
      writingConsent = { ...writingConsent, [provider]: approved };
      return writingConsent;
    },
    context: async ({ teamId }: { teamId: string }) => ({
      teamName:
        ranking.teams.find((team) => team.teamId === teamId)?.teamName || 'Unavailable team',
      year: 2026,
      throughWeek: 1,
      facts: ['Completed scoring evidence: 120.0 points'],
      depth: [
        'Starter: Current receiver · 18.0 projected',
        'Bench: Current reserve · 8.0 projected',
      ],
      depthNote: 'Only currently owned players are included.',
      depthSnapshotAt: '2026-10-04T00:00:00Z',
      notes: ['Historical roster unavailable before this snapshot.'],
    }),
    generate: async () => 'Verified suggestion from the selected team context.',
  },
  getLiveLeague: async (id: string) =>
    (await appApi.getLiveMatchups()).find((entry) => entry.leagueId === id),
  ...editorApi,
  listLeagues: async () => afterPreviewData([league]),
  getInsights: async () => afterPreviewData(data),
  getTradeReplay: async () => ({
    teams: { a: 'Fourth & Long', b: 'Sunday Stunners' },
    notes: [],
    moves: [{ id: 'tx', playerId: '1', from: 'a', to: 'b', type: 'trade', week: 2, timestamp: 1 }],
    weeks: [
      {
        week: 2,
        slots: ['QB'],
        scores: { a: 12, b: 24 },
        games: [{ home: 'a', away: 'b' }],
        players: [
          { id: '1', team: 'b', name: 'Traded QB', eligible: ['QB'], projected: 20, actual: 24 },
          { id: '2', team: 'a', name: 'Bench QB', eligible: ['QB'], projected: 15, actual: 12 },
          { id: '3', team: null, name: 'Top scorer', eligible: ['QB'], projected: 6, actual: 27 },
          { id: '4', team: null, name: 'Alternate QB', eligible: ['QB'], projected: 12, actual: 9 },
        ],
      },
    ],
  }),
  getRankings: async () => afterPreviewData(await editorApi.getRankings(league.leagueId)),
  getLeague: async () => league,
  getLeagueSeasons: async () => ({
    years: [2026, 2025, 2024],
    activeSeason: 2026,
    activeManagerKeys: data.teams.map((team) => team.teamId),
  }),
  getLiveMatchups: async () =>
    afterPreviewData([
      {
        leagueId: league.leagueId,
        leagueName: league.leagueName,
        provider: 'Sleeper',
        season: 2026,
        week: 5,
        capturedAt: '2026-10-04T00:00:00Z',
        matchups: [
          {
            id: '1',
            home: { teamId: '1', name: 'Fourth & Long', score: 103.24, players: [] },
            away: { teamId: '2', name: 'Sunday Stunners', score: 98.42, players: [] },
          },
        ],
      },
    ]),
  managedTeam: {
    get: async () => ({ teamId: '1', needsReselection: false, teams: ranking.teams }),
    save: async (_id: string, _year: number, teamId: string | null) => ({
      teamId,
      needsReselection: false,
      teams: ranking.teams,
    }),
  },
  management: {
    archived: async () => [],
    deleting: async () => [],
    archive: async () => {},
    rename: async (_id: string, leagueName: string) => ({ ...league, leagueName }),
    updateProviderId: async () => league,
    delete: async () => {},
  },
};
const publicApi = { ...appApi, dispose: () => {} } as unknown as PublicInsightsApi;
const credentialsApi = {
  saveEspnCredentials: async () => ({ configured: true, onboardingComplete: true }),
  removeEspnCredentials: async () => ({ configured: false, onboardingComplete: true }),
  skipEspnSetup: async () => ({ configured: false, onboardingComplete: true }),
  getEspnCredentialStatus: async () =>
    afterPreviewData({ configured: false, onboardingComplete: true }),
};

export function StudioPreview() {
  const path = useRouterState({ select: (state) => state.location.pathname });
  const [insightsSearch, setInsightsSearch] = useState({ leagueId: '123', year: 2026 });
  const [historySearch, setHistorySearch] = useState<{ leagueId: string; years?: number[] }>({
    leagueId: '123',
    years: [2025, 2024],
  });
  return (
    <SessionContext value={{ isAuthenticated: true, signOut: () => {} }}>
      <ApiContext value={appApi as never}>
        <InsightsAccess publicApi={publicApi}>
          <AppShell>
            {path === '/players' ? (
              <PlayerProfilesPage search={{ leagueId: '123', year: 2026 }} />
            ) : path === '/trades' ? (
              <TradeAnalyzerPage search={{ leagueId: '123', year: 2026 }} />
            ) : path === '/tools' ? (
              <OtherToolsPage />
            ) : path === '/trade-replay' ? (
              <TradeReplayPage
                key={insightsSearch.year}
                search={insightsSearch}
                onContextChange={setInsightsSearch}
              />
            ) : path === '/overview' ? (
              <WeeklyOverviewPage />
            ) : path === '/profile' ? (
              <ProfilePage
                api={accountApi}
                settings={<EspnSetup api={credentialsApi} settings />}
              />
            ) : path === '/leagues/manage' ? (
              <ManageLeagues api={appApi as never} />
            ) : path === '/leagues/new' ? (
              <CreateLeague api={appApi as never} onCreated={() => {}} onCancel={() => {}} />
            ) : path === '/espn' ? (
              <EspnSetup api={credentialsApi} settings />
            ) : path === '/insights' || path === '/playoffs' ? (
              <InsightsPage
                playoff={path === '/playoffs'}
                search={insightsSearch}
                navigate={async ({ search }) => setInsightsSearch(search)}
              />
            ) : path === '/history' ? (
              <HistoryPage
                search={historySearch}
                navigate={async ({ search }) => setHistorySearch(search)}
              />
            ) : (
              <RankingEditor api={appApi} league={league} year={2026} week={2} />
            )}
          </AppShell>
        </InsightsAccess>
      </ApiContext>
    </SessionContext>
  );
}
