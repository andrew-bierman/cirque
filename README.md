<p align="center"><img src="assets/cirque-icon.png" width="96" alt="Cirque"></p>

# Cirque

Cirque is a free mountain snow forecast. It shows 15 days of hourly and daily snowfall for base, mid-mountain and summit, and puts it on a 3D winter terrain map. No account, no paywall.

**[cirque.ski](https://cirque.ski)** · [App Store](https://apps.apple.com/us/app/cirque-ski-snow-forecast/id6845799056) · [API](https://api.cirque.ski/v1/health)

![Cirque forecast for a resort, by elevation band](assets/cirque-web-preview.png)

| 3D terrain and layers | Home |
| :---: | :---: |
| ![3D winter terrain map](assets/cirque-map-winter-3d.png) | ![Cirque home page](assets/cirque-landing-preview.png) |

## What you get

- 15-day forecasts for 40 curated resorts across Utah, North America, Europe, Japan and the Southern Hemisphere, plus any point you search for.
- Forecasts blend several weather models per region (ECMWF, HRRR, NBM, GFS, GEM, ICON, AROME, JMA) and show a low–high range, not one number.
- 3D map with slope angle, aspect, snow line, SNOTEL stations and radar (web only).
- Native app for iPhone, iPad, and Mac with Home Screen and Lock Screen widgets.
- Built only on free public data (Open-Meteo, NOAA, USDA SNOTEL, RainViewer).

## Run it

```sh
bun install
bun run dev:portless      # API + web on *.localhost
```

Forecast engine (Python): `cd apps/engine && uv sync && uv run pytest`
Apple app: `cd apps/apple && xcodegen generate && open Cirque.xcodeproj`

## More

- [How Cirque forecasts mountain snow](docs/research/how-cirque-works.md)
- [Architecture](docs/architecture.md)
- [Research notes and benchmarks](docs/research/benchmarks.md) — research results, not live accuracy
- [Read-only MCP server](apps/mcp/README.md)

## License

GPL-3.0-or-later. Contributions welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
