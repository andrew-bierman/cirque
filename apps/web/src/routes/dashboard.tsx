import App from "@/App";
import { validateResortContextSearch } from "@/lib/search-params";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard")({
  validateSearch: validateResortContextSearch,
  head: () => ({
    meta: [
      { title: "Dashboard — Cirque" },
      {
        name: "description",
        content:
          "High-density mountain forecast dashboard with live featured snowfall rankings, quick resort links, and Cirque ML holdout benchmarks.",
      },
      { property: "og:title", content: "Dashboard — Cirque" },
      {
        property: "og:description",
        content:
          "Live featured resort snowfall rankings and 10-winter Cirque ML holdout leaderboard.",
      },
    ],
  }),
  component: DashboardRouteComponent,
});

function DashboardRouteComponent() {
  const search = Route.useSearch();
  return <App activeTab="dashboard" routeSlug={search.resort} />;
}
