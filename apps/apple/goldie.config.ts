/**
 * Goldie configuration for Cirque App Store screenshots & preview videos.
 *
 * Run on macOS with Xcode & iOS Simulators:
 *   bash apps/apple/scripts/render_goldie.sh
 * Or preview/tweak live in the Goldie studio:
 *   cd apps/apple && goldie studio
 */

const APP_ROOT = new URL(".", import.meta.url).pathname.replace(/\/$/, "");

const config = {
  appRoot: APP_ROOT,
  appPath:
    process.env.CIRQUE_SIM_APP_PATH ??
    `${APP_ROOT}/.build/GoldieDerivedData/Build/Products/Release-iphonesimulator/Cirque.app`,
  bundleId: "com.biermancollective.cirque.app",
  devices: ["iphone-6.9", "ipad-13"],
  locales: ["en-US"],
  appearance: "dark",
  frame: {
    variant: {
      "iphone-6.9": "17-pro-blue",
      "ipad-13": "ipad-pro-13-space-gray",
    },
  },
  theme: {
    background: "linear-gradient(160deg, #041538 0%, #0A2558 55%, #164789 100%)",
    headlineColor: "#F8FAFC",
    subheadColor: "#BAE6FD",
    fontFamily: '-apple-system, "SF Pro Display", system-ui, sans-serif',
    copyHeightRatio: 0.24,
    deviceWidthRatio: 0.84,
    template: ["hero", "panorama", "tilt", "offset", "minimal"],
    layout: "classic",
  },
  store: {
    name: "Cirque",
    subtitle: { "en-US": "Elevation-Band Snow Forecasts" },
    developer: "Bierman Collective LLC",
    category: "Weather",
    rating: 4.9,
    ratingCount: "New Release",
    ageRating: "4+",
    price: "Free",
    description: {
      "en-US":
        "Precision mountain snow forecasting across Base, Mid, and Summit elevation bands. Backed by multi-model NWP consensus, learned snow-to-liquid ratios, and live SNOTEL verification.",
    },
  },
  scenes: [
    {
      kind: "screenshot",
      id: "01-forecast",
      flow: "store-01-forecast",
      headline: { "en-US": "Elevation-Band Snow Forecasts" },
      subhead: {
        "en-US": "Base, mid, and summit powder totals calibrated for alpine terrain.",
      },
    },
    {
      kind: "screenshot",
      id: "02-charts",
      flow: "store-02-charts",
      headline: { "en-US": "48-Hour Alpine & Wind Charts" },
      subhead: {
        "en-US": "Track snowfall bursts, freezing levels, and ridgeline gusts hour by hour.",
      },
    },
    {
      kind: "screenshot",
      id: "03-map",
      flow: "store-03-map",
      headline: { "en-US": "Interactive Powder Map" },
      subhead: {
        "en-US": "See snow totals and powder scores for 24h, 48h, and 7-day horizons across North America, Europe, Japan, and the Southern Hemisphere.",
      },
    },
    {
      kind: "screenshot",
      id: "04-compare",
      flow: "store-04-compare",
      headline: { "en-US": "Compare Mountains Side by Side" },
      subhead: {
        "en-US": "Rank resorts and backcountry peaks by 24h, 48h, and 7d snowfall.",
      },
    },
    {
      kind: "screenshot",
      id: "05-accuracy",
      flow: "store-05-accuracy",
      headline: { "en-US": "Transparent SNOTEL Accuracy" },
      subhead: {
        "en-US": "Verify forecast skill head-to-head against live mountain telemetry.",
      },
    },
  ],
};

export default config;
