import { AnalyticsPreview } from './AnalyticsPreview';
import { SeasonStrengthPreview } from './SeasonStrengthPreview';
import { HistoryPreview, HistoryPagePreview } from './HistoryPreview';
import { createRoot } from 'react-dom/client';
import { Container } from '@chakra-ui/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { Provider } from '../../src/components/ui/provider';
import { RankingEditor } from '../../src/components/RankingEditor';
import { CreateLeague } from '../../src/components/CreateLeague';
import { RankingPreview } from '../../src/components/RankingPreview';
import { ScoreTrend } from '../../src/components/ScoreTrend';
import { PlayoffForecast } from '../../src/components/PlayoffForecast';
import { LeagueSummary } from '../../src/components/LeagueSummary';
import { api, league, ranking, history, playoffData } from './fixture';
import '../../src/index.css';
import '../../src/studio.css';
import '../../src/explorer.css';
import { PalettePreview } from './PalettePreview';
import { LiveWorkspace } from './LiveWorkspace';
import { OverviewPreview } from './OverviewPreview';
import { StudioPreview } from './StudioPreview';
import { PlayersPreview } from './PlayersPreview';
import { TradePreview } from './TradePreview';
import { CalibrationPreview } from './CalibrationPreview';
import { PlayoffPathsPreview } from './PlayoffPathsPreview';
const mode = new URLSearchParams(location.search).get('mode');
function PreviewApp() {
  if (mode?.startsWith('workspace-'))
    return (
      <Provider>
        <StudioPreview />
      </Provider>
    );
  if (mode === 'live')
    return (
      <Provider>
        <LiveWorkspace />
      </Provider>
    );
  return (
    <Provider>
      {mode === 'editor-header' && (
        <header className="workspace-header" style={{ height: 128 }}>
          Studio header
        </header>
      )}
      <Container className="studio-surface" maxW="1280px" p={4}>
        {mode === 'analytics' ? (
          <AnalyticsPreview />
        ) : mode === 'history-page' ? (
          <HistoryPagePreview />
        ) : mode === 'history' ? (
          <HistoryPreview />
        ) : mode === 'season-strength' ? (
          <SeasonStrengthPreview />
        ) : mode === 'players' ? (
          <PlayersPreview />
        ) : mode === 'trade' || mode === 'trade-suggestions' ? (
          <TradePreview suggestions={mode === 'trade-suggestions'} />
        ) : mode === 'overview' ? (
          <OverviewPreview />
        ) : mode === 'palette' ? (
          <PalettePreview />
        ) : mode === 'create' ? (
          <CreateLeague
            api={api}
            onCreated={() => {
              document.title = 'League created';
            }}
            onCancel={() => {}}
          />
        ) : mode === 'export' ? (
          <div className="export-canvas">
            <RankingPreview league={league} ranking={ranking} history={history} />
          </div>
        ) : mode === 'chart' ? (
          <ScoreTrend
            teams={[{ teamId: '1', teamName: 'Fourth & Long' }]}
            scores={[1, 2, 3].map((week) => ({
              teamId: '1',
              week,
              actual: 95 + week * 10,
              projected: 105,
              starters: [],
            }))}
          />
        ) : mode === 'calibration' ? (
          <CalibrationPreview />
        ) : mode === 'playoff-paths' ? (
          <PlayoffPathsPreview />
        ) : mode === 'playoffs' ? (
          <PlayoffForecast data={playoffData} />
        ) : mode === 'season-summary' ? (
          <LeagueSummary
            records={[
              {
                year: 2026,
                data: {
                  ...playoffData,
                  teams: playoffData.teams.map((team) => ({
                    ...team,
                    managerKey: team.teamId,
                    weeks: 4,
                    total: 400,
                    average: 100,
                    best: 120,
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
                },
              },
            ]}
          />
        ) : (
          <RankingEditor
            api={
              mode === 'theme'
                ? {
                    ...api,
                    subject: new URLSearchParams(location.search).get('owner') || 'theme-owner',
                    publishing: {
                      status: async () => null,
                      publish: async () => ({
                        publicId: 'theme-edition',
                        revision: 1,
                        publishedAt: '2026-10-15',
                      }),
                      unpublish: async () => {},
                    },
                  }
                : api
            }
            league={league}
            year={2026}
            week={2}
            initialEditingMode="all"
          />
        )}
      </Container>
    </Provider>
  );
}

const rootRoute = createRootRoute();
const previewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: PreviewApp,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([
    previewRoute,
    createRoute({ getParentRoute: () => rootRoute, path: '/live', component: PreviewApp }),
    ...[
      '/overview',
      '/profile',
      '/leagues/manage',
      '/leagues/new',
      '/espn',
      '/insights',
      '/playoffs',
      '/history',
      '/tools',
      '/players',
      '/trades',
      '/trade-replay',
    ].map((path) => createRoute({ getParentRoute: () => rootRoute, path, component: PreviewApp })),
  ]),
  history: createMemoryHistory({
    initialEntries: [
      mode?.startsWith('workspace-')
        ? ({
            overview: '/overview',
            profile: '/profile',
            manage: '/leagues/manage',
            create: '/leagues/new',
            espn: '/espn',
            insights: '/insights',
            playoffs: '/playoffs',
            history: '/history',
          }[mode.slice(10)] ?? '/')
        : mode === 'live'
          ? '/live'
          : '/',
    ],
  }),
});

createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />);
