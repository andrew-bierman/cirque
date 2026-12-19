import App from "@/app";
import {
  fetchDashboard,
  getSsrLoaderFetchOptions,
  shouldRunSsrLoader,
} from "@/lib/api";
import { validateResortContextSearch } from "@/lib/search-params";
import {
  CIRQUE_BENCHMARK_SUMMARY,
  CIRQUE_MODEL_DISPLAY_NAME,
  type DashboardResponse,
} from "@cirque/contracts";
import { createFileRoute } from "@tanstack/react-router";

export interface DashboardLoaderData {
  dashboard: DashboardResponse | null;
}

export const Route = createFileRoute("/dashboard")({
  validateSearch: validateResortContextSearch,
  loader: async ({ context }): Promise<DashboardLoaderData> => {
    if (!shouldRunSsrLoader()) {
      return { dashboard: null };
    }
    try {
      const result = await context.queryClient.ensureQueryData({
        queryKey: ["dashboard"],
        queryFn: () => fetchDashboard(getSsrLoaderFetchOptions()),
        staleTime: 1000 * 60 * 5,
        retry: false,
      });
      return { dashboard: result.data };
    } catch {
      return { dashboard: null };
    }
  },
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
        content: `Live featured resort snowfall rankings and ${CIRQUE_BENCHMARK_SUMMARY.totalStations}-station ${CIRQUE_MODEL_DISPLAY_NAME} research holdout leaderboard.`,
      },
    ],
  }),
  component: DashboardRouteComponent,
});

function DashboardRouteComponent() {
  const search = Route.useSearch();
  const loaderData = Route.useLoaderData();
  return (
    <App
      activeTab="dashboard"
      routeSlug={search.resort}
      ssrHasData={Boolean(loaderData?.dashboard)}
    />
  );
}
