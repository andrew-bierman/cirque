import LandingPage from "@/components/landing-page";
import { loadDefaultToDashboard } from "@/lib/preferences";
import { validateCirqueSearch } from "@/lib/search-params";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

export const Route = createFileRoute("/")({
  validateSearch: validateCirqueSearch,
  beforeLoad: ({ search }) => {
    if (search.tab === "dashboard") {
      throw redirect({
        to: "/dashboard",
        search: search.resort ? { resort: search.resort } : undefined,
        replace: true,
      });
    }
    if (search.tab === "map") {
      if (search.resort) {
        throw redirect({
          to: "/map/$slug",
          params: { slug: search.resort },
          replace: true,
        });
      }
      throw redirect({ to: "/map", replace: true });
    }
    if (search.tab === "compare") {
      throw redirect({
        to: "/compare",
        search: search.resort ? { resort: search.resort } : undefined,
        replace: true,
      });
    }
    if (search.tab === "accuracy") {
      throw redirect({
        to: "/accuracy",
        search: search.resort ? { resort: search.resort } : undefined,
        replace: true,
      });
    }
    if (search.resort || search.tab === "forecast" || search.band) {
      throw redirect({
        to: "/forecast/$slug",
        params: { slug: search.resort ?? "alta" },
        search: search.band ? { band: search.band } : undefined,
        replace: true,
      });
    }
  },
  head: () => ({
    meta: [
      { title: "Cirque — Mountain Snow Forecasts, Calibrated by Elevation" },
      {
        name: "description",
        content:
          "Elevation-calibrated mountain snow forecasts across Base, Mid, and Summit bands with multi-model NWP consensus, 3D winter terrain, and SNOTEL verification.",
      },
      {
        property: "og:title",
        content: "Cirque — Mountain Snow Forecasts, Calibrated by Elevation",
      },
      {
        property: "og:description",
        content:
          "Elevation-calibrated mountain snow forecasts across Base, Mid, and Summit bands. Free, open-source, and verified against SNOTEL.",
      },
      { property: "og:url", content: "https://cirque.ski/" },
    ],
  }),
  component: IndexRouteComponent,
});

function IndexRouteComponent() {
  const navigate = useNavigate();

  useEffect(() => {
    if (loadDefaultToDashboard()) {
      void navigate({ to: "/dashboard", replace: true });
    }
  }, [navigate]);

  return <LandingPage />;
}
