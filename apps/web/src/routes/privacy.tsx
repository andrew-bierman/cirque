import PrivacyPage from "@/components/PrivacyPage";
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy Policy — Cirque" },
      {
        name: "description",
        content:
          "Cirque delivers mountain weather and ski forecasts without accounts, tracking, or personal data collection.",
      },
      { property: "og:title", content: "Privacy Policy — Cirque" },
      {
        property: "og:description",
        content:
          "Data Not Collected — Cirque stores preferences strictly on-device with zero tracking.",
      },
    ],
  }),
  component: PrivacyPage,
});
