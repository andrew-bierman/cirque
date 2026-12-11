import App from "@/App";
import {
  pointLocationFromForecastSearch,
  validateForecastSearch,
} from "@/lib/search-params";
import { getResortBySlug } from "@cirque/contracts";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/forecast/$slug")({
  validateSearch: validateForecastSearch,
  head: ({ params, match }) => {
    if (params.slug === "point") {
      const pointName = match.search.name?.trim();
      const title = pointName
        ? `${pointName} Snow Forecast — Cirque`
        : "Global Point Forecast — Cirque";
      const description = pointName
        ? `Elevation-calibrated mountain snow forecast for ${pointName} on Cirque.`
        : "Elevation-calibrated global mountain point snow forecast on Cirque.";
      return {
        meta: [
          { title },
          { name: "description", content: description },
          { property: "og:title", content: title },
          { property: "og:description", content: description },
        ],
      };
    }

    const resort = getResortBySlug(params.slug);
    if (!resort) {
      return {
        meta: [
          { title: "Mountain Snow Forecast — Cirque" },
          { property: "og:title", content: "Mountain Snow Forecast — Cirque" },
        ],
      };
    }

    const title = `${resort.name} Snow Forecast — Cirque`;
    const description = `Base (${resort.bands.base.elevationFt.toLocaleString("en-US")} ft), Mid, and Summit (${resort.bands.summit.elevationFt.toLocaleString("en-US")} ft) snow forecast for ${resort.name} (${resort.region}, ${resort.country}).`;
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        {
          property: "og:url",
          content: `https://cirque.ski/forecast/${resort.slug}`,
        },
      ],
    };
  },
  component: ForecastSlugRouteComponent,
});

function ForecastSlugRouteComponent() {
  const { slug } = Route.useParams();
  const search = Route.useSearch();
  const pointLocation =
    slug === "point" ? pointLocationFromForecastSearch(search) : null;

  return (
    <App
      activeTab="forecast"
      routeSlug={slug}
      selectedBand={search.band}
      pointLocation={pointLocation}
    />
  );
}
