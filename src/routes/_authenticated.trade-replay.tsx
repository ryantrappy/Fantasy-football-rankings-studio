import { createFileRoute } from '@tanstack/react-router';
import { TradeReplayPage } from '../components/TradeReplayPage';
import { validateStudioSearch } from '../studio-selection';
export const Route = createFileRoute('/_authenticated/trade-replay')({
  validateSearch: validateStudioSearch,
  component: () => {
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    const { sessionApi } = Route.useRouteContext();
    return (
      <TradeReplayPage
        key={JSON.stringify([sessionApi?.subject, search.leagueId, search.year])}
        search={search}
        onContextChange={(context) => {
          if (context.leagueId !== search.leagueId || context.year !== search.year) {
            void navigate({ search: context, replace: true });
          }
        }}
      />
    );
  },
});
