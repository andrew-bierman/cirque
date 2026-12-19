import App from "@/app";
import { EditorialChrome } from "@/components/editorial-chrome";
import { isKnownMapRouteSlug } from "@/lib/forecast-route";
import { getResortBySlug } from "@cirque/contracts";
import { Link, createFileRoute, notFound } from "@tanstack/react-router";

export const Route = createFileRoute("/map_/$slug")({
  loader: ({ params }) => {
    if (!isKnownMapRouteSlug(params.slug)) {
      throw notFound();
    }
  },
  head: ({ params }) => {
    const resort = getResortBySlug(params.slug);
    const title = resort
      ? `${resort.name} 3D Snow Map — Cirque`
      : "3D Winter Snow Map — Cirque";
    const description = resort
      ? `3D winter terrain, slope angle, aspect shading, and SNOTEL telemetry around ${resort.name} (${resort.region}, ${resort.country}).`
      : "Interactive 3D terrain snow map with slope angle, aspect shading, and live SNOTEL telemetry.";
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
      ],
    };
  },
  component: MapSlugRouteComponent,
  notFoundComponent: MapNotFoundComponent,
});

function MapNotFoundComponent() {
  return (
    <EditorialChrome>
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-2xl px-4 py-16 sm:px-6">
        <div className="space-y-4">
          <p className="text-xs font-medium tracking-wide text-ink-muted uppercase">
            404 — Unknown Resort
          </p>
          <h1 className="text-3xl font-semibold tracking-tight text-ink">
            Resort map not found
          </h1>
          <p className="text-sm leading-relaxed text-ink-secondary">
            No tracked resort matches that map URL. Open the global 3D snow map or browse
            all tracked mountains on the dashboard.
          </p>
          <div className="flex flex-wrap gap-3 pt-2 text-sm font-medium">
            <Link
              to="/map"
              className="rounded-lg bg-ink px-4 py-2 text-surface hover:opacity-90"
            >
              Open Global 3D Map
            </Link>
            <Link
              to="/dashboard"
              className="rounded-lg border border-border px-4 py-2 text-ink hover:bg-surface-subtle"
            >
              Browse All Resorts
            </Link>
          </div>
        </div>
      </main>
    </EditorialChrome>
  );
}

function MapSlugRouteComponent() {
  const { slug } = Route.useParams();
  return <App activeTab="map" routeSlug={slug} />;
}
