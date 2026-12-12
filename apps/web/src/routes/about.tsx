import LandingPage from "@/components/landing-page";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/about")({
  head: () => ({
    meta: [
      { title: "About Cirque — Elevation-Calibrated Mountain Weather" },
      {
        name: "description",
        content:
          "How Cirque combines multi-model NWP consensus with learned snow-liquid ratios across Base, Mid, and Summit elevations.",
      },
      {
        property: "og:title",
        content: "About Cirque — Elevation-Calibrated Mountain Weather",
      },
      {
        property: "og:description",
        content:
          "Open-source mountain snow forecasts calibrated by elevation and verified against SNOTEL.",
      },
    ],
  }),
  component: LandingPage,
});
