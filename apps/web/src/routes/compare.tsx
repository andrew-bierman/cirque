import App from "@/App";
import { validateResortContextSearch } from "@/lib/search-params";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/compare")({
  validateSearch: validateResortContextSearch,
  head: () => ({
    meta: [
      { title: "Powder Chase Comparison — Cirque" },
      {
        name: "description",
        content:
          "Compare 24h, 48h, and 7-day snowfall totals, crystal density (SLR), and powder scores across curated ski resorts and backcountry peaks.",
      },
      { property: "og:title", content: "Powder Chase Comparison — Cirque" },
      {
        property: "og:description",
        content:
          "Multi-resort storm comparison across 24h, 48h, and 7-day snowfall windows on Cirque.",
      },
    ],
  }),
  component: CompareRouteComponent,
});

function CompareRouteComponent() {
  const search = Route.useSearch();
  return <App activeTab="compare" routeSlug={search.resort} />;
}
