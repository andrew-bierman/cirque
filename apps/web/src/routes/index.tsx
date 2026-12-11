import App from "@/App";
import { validateCirqueSearch } from "@/lib/search-params";
import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  validateSearch: validateCirqueSearch,
  beforeLoad: ({ search }) => {
    if (search.tab === "map") {
      if (search.resort) {
        throw redirect({
          to: "/map/$slug",
          params: { slug: search.resort },
          replace: true,
        });
      }
      throw redirect({ to: "/map", replace: true });
    }
    if (search.tab === "compare") {
      throw redirect({
        to: "/compare",
        search: search.resort ? { resort: search.resort } : undefined,
        replace: true,
      });
    }
    if (search.tab === "accuracy") {
      throw redirect({
        to: "/accuracy",
        search: search.resort ? { resort: search.resort } : undefined,
        replace: true,
      });
    }
    if (search.resort) {
      throw redirect({
        to: "/forecast/$slug",
        params: { slug: search.resort },
        search: search.band ? { band: search.band } : undefined,
        replace: true,
      });
    }
  },
  component: IndexRouteComponent,
});

function IndexRouteComponent() {
  const search = Route.useSearch();
  return <App activeTab="forecast" selectedBand={search.band} />;
}
