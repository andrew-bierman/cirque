import App from "@/app";
import { getResortBySlug } from "@cirque/contracts";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/map_/$slug")({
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
});

function MapSlugRouteComponent() {
  const { slug } = Route.useParams();
  return <App activeTab="map" routeSlug={slug} />;
}
