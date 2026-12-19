import App from "@/app";
import { EditorialChrome } from "@/components/editorial-chrome";
import { fetchForecast, getEnvApiBaseUrl } from "@/lib/api";
import {
  pointLocationFromForecastSearch,
  validateForecastSearch,
} from "@/lib/search-params";
import { formatSnow, getSnowQualityMeta } from "@/lib/units";
import { isKnownForecastRouteSlug } from "@/lib/forecast-route";
import { type ForecastResponse, getResortBySlug } from "@cirque/contracts";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";

const OG_IMAGE_URL = "https://cirque.ski/og-image.png";

export interface ForecastLoaderData {
  forecast: ForecastResponse | null;
  slug: string;
}

function buildForecastMeta({
  title,
  description,
  url,
}: {
  title: string;
  description: string;
  url: string;
}) {
  return {
    meta: [
      { title },
      { name: "description", content: description },
      { property: "og:type", content: "website" },
      { property: "og:title", content: title },
      { property: "og:description", content: description },
      { property: "og:url", content: url },
      { property: "og:image", content: OG_IMAGE_URL },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: title },
      { name: "twitter:description", content: description },
      { name: "twitter:image", content: OG_IMAGE_URL },
    ],
  };
}

export const Route = createFileRoute("/forecast/$slug")({
  validateSearch: validateForecastSearch,
  loader: async ({ params, context }): Promise<ForecastLoaderData> => {
    if (!isKnownForecastRouteSlug(params.slug)) {
      throw notFound();
    }
    if (params.slug === "point") {
      return { forecast: null, slug: params.slug };
    }
    if (typeof window === "undefined" && !getEnvApiBaseUrl()) {
      return { forecast: null, slug: params.slug };
    }
    try {
      const signal =
        typeof window === "undefined" &&
        typeof AbortSignal !== "undefined" &&
        "timeout" in AbortSignal
          ? AbortSignal.timeout(2500)
          : undefined;
      const result = await context.queryClient.ensureQueryData({
        queryKey: ["forecast", params.slug],
        queryFn: () =>
          fetchForecast(params.slug, {
            signal,
            allowFixtureFallback: typeof window !== "undefined" ? undefined : false,
          }),
        staleTime: 1000 * 60 * 10,
      });
      return { forecast: result.data, slug: params.slug };
    } catch {
      return { forecast: null, slug: params.slug };
    }
  },
  head: ({ params, match, loaderData }) => {
    if (params.slug === "point") {
      const pointName = match.search.name?.trim();
      const title = pointName
        ? `${pointName} Snow Forecast — Cirque`
        : "Global Point Forecast — Cirque";
      const description = pointName
        ? `Elevation-calibrated mountain snow forecast for ${pointName} on Cirque.`
        : "Elevation-calibrated global mountain point snow forecast on Cirque.";
      return buildForecastMeta({
        title,
        description,
        url: "https://cirque.ski/forecast/point",
      });
    }

    const resort = getResortBySlug(params.slug);
    const forecast = loaderData?.forecast ?? null;

    if (!resort && !forecast) {
      return buildForecastMeta({
        title: "Mountain Snow Forecast — Cirque",
        description:
          "Elevation-calibrated mountain snow forecasts across Base, Mid, and Summit bands on Cirque.",
        url: `https://cirque.ski/forecast/${encodeURIComponent(params.slug)}`,
      });
    }

    const mountainName = resort?.name ?? forecast?.resortName ?? params.slug;
    const regionLabel = resort
      ? `${resort.region}, ${resort.country}`
      : (forecast?.region ?? "Mountain Forecast");
    const title = `${mountainName} Snow Forecast — Cirque`;
    const url = `https://cirque.ski/forecast/${resort?.slug ?? encodeURIComponent(params.slug)}`;

    let description: string;
    if (forecast) {
      const bandKey = match.search.band ?? "mid";
      const band = forecast.bands[bandKey];
      const snow24h = formatSnow(band.snow24h.p50Cm, "imperial");
      const snow48h = formatSnow(band.snow48h.p50Cm, "imperial");
      const quality = getSnowQualityMeta(band.snowQuality).label;
      const score = band.powderScore.toFixed(1);
      const bandLabel =
        bandKey === "base" ? "Base" : bandKey === "summit" ? "Summit" : "Mid";
      description = `${mountainName} (${regionLabel}): ${snow24h} 24h / ${snow48h} 48h snow (${bandLabel}) · ${quality} · Powder Score ${score}/10. ${forecast.briefing.headline}`;
    } else if (resort) {
      description = `Base (${resort.bands.base.elevationFt.toLocaleString("en-US")} ft), Mid, and Summit (${resort.bands.summit.elevationFt.toLocaleString("en-US")} ft) snow forecast for ${resort.name} (${resort.region}, ${resort.country}).`;
    } else {
      description = `Elevation-calibrated mountain snow forecast for ${mountainName} on Cirque.`;
    }

    return buildForecastMeta({ title, description, url });
  },
  component: ForecastSlugRouteComponent,
  notFoundComponent: ForecastNotFoundComponent,
});

function ForecastNotFoundComponent() {
  return (
    <EditorialChrome>
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-2xl px-4 py-16 sm:px-6">
        <div className="space-y-4">
          <p className="text-xs font-medium tracking-wide text-ink-muted uppercase">
            404 — Unknown Resort
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-ink">
            Resort not found
          </h1>
          <p className="text-sm leading-relaxed text-ink-secondary">
            No tracked resort matches that URL. Browse all tracked mountains on the
            dashboard or search any peak worldwide.
          </p>
          <div className="flex flex-wrap gap-3 pt-2 text-sm font-medium">
            <Link
              to="/dashboard"
              className="rounded-lg bg-ink px-4 py-2 text-surface hover:opacity-90"
            >
              Browse All Resorts
            </Link>
            <Link
              to="/"
              className="rounded-lg border border-border px-4 py-2 text-ink hover:bg-surface-subtle"
            >
              Back to Home
            </Link>
          </div>
        </div>
      </main>
    </EditorialChrome>
  );
}

function ForecastPointMissingComponent() {
  return (
    <EditorialChrome>
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-2xl px-4 py-16 sm:px-6">
        <div className="space-y-4">
          <p className="text-xs font-medium tracking-wide text-ink-muted uppercase">
            Missing Coordinates
          </p>
          <h1 className="text-2xl font-semibold text-ink">
            Coordinates required for point forecast
          </h1>
          <p className="text-sm text-ink-secondary">
            Provide valid <code className="font-mono">lat</code> and{" "}
            <code className="font-mono">lon</code> query parameters, or browse
            our curated resort forecasts.
          </p>
          <div className="flex flex-wrap gap-3 pt-2 text-sm font-medium">
            <Link
              to="/dashboard"
              className="rounded-lg bg-ink px-4 py-2 text-surface hover:opacity-90"
            >
              Browse All Resorts
            </Link>
          </div>
        </div>
      </main>
    </EditorialChrome>
  );
}

function ForecastSlugRouteComponent() {
  const { slug } = Route.useParams();
  const search = Route.useSearch();
  const loaderData = Route.useLoaderData();
  const pointLocation =
    slug === "point" ? pointLocationFromForecastSearch(search) : null;

  if (slug === "point" && !pointLocation) {
    return <ForecastPointMissingComponent />;
  }

  return (
    <App
      activeTab="forecast"
      routeSlug={slug}
      selectedBand={search.band}
      pointLocation={pointLocation}
      ssrHasData={Boolean(loaderData?.forecast)}
    />
  );
}
