import App from "@/app";
import { validateResortContextSearch } from "@/lib/search-params";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/accuracy")({
  validateSearch: validateResortContextSearch,
  head: () => ({
    meta: [
      { title: "SNOTEL Verification & Accuracy — Cirque" },
      {
        name: "description",
        content:
          "PowderBench SNOTEL verification scorecard comparing Cirque ML against ECMWF, HRRR, GFS, NBM, and ICON, plus historical storm replay.",
      },
      { property: "og:title", content: "SNOTEL Verification & Accuracy — Cirque" },
      {
        property: "og:description",
        content:
          "Live SNOTEL forecast verification scorecard and historical storm replay on Cirque.",
      },
    ],
  }),
  component: AccuracyRouteComponent,
});

function AccuracyRouteComponent() {
  const search = Route.useSearch();
  return <App activeTab="accuracy" routeSlug={search.resort} />;
}
