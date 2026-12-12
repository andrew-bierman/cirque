import App from "@/app";
import { fetchCompare, getEnvApiBaseUrl } from "@/lib/api";
import { validateResortContextSearch } from "@/lib/search-params";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/compare")({
  validateSearch: validateResortContextSearch,
  loader: async ({ context }) => {
    if (typeof window === "undefined" && !getEnvApiBaseUrl()) {
      return { count: 0 };
    }
    try {
      const signal =
        typeof window === "undefined" &&
        typeof AbortSignal !== "undefined" &&
        "timeout" in AbortSignal
          ? AbortSignal.timeout(2500)
          : undefined;
      const result = await context.queryClient.ensureQueryData({
        queryKey: ["compare"],
        queryFn: () =>
          fetchCompare({
            signal,
            allowFixtureFallback: typeof window !== "undefined" ? undefined : false,
          }),
        staleTime: 1000 * 60 * 10,
      });
      return { count: result.data.length };
    } catch {
      return { count: 0 };
    }
  },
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
