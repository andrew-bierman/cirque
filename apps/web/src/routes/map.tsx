import App from "@/App";
import { validateResortContextSearch } from "@/lib/search-params";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/map")({
  validateSearch: validateResortContextSearch,
  head: () => ({
    meta: [
      { title: "3D Winter Snow Map — Cirque" },
      {
        name: "description",
        content:
          "Interactive 3D terrain snow map with slope angle, aspect shading, live snow line contours, radar, and SNOTEL stations.",
      },
      { property: "og:title", content: "3D Winter Snow Map — Cirque" },
      {
        property: "og:description",
        content:
          "Interactive 3D terrain snow map with slope angle, aspect shading, and live SNOTEL telemetry.",
      },
    ],
  }),
  component: MapRouteComponent,
});

function MapRouteComponent() {
  const search = Route.useSearch();
  return <App activeTab="map" routeSlug={search.resort} />;
}
