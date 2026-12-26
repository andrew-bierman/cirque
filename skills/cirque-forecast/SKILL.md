---
name: cirque-forecast
description: Use when the user asks about ski resort snowfall, powder forecasts, Base/Mid/Summit elevations, SNOTEL snowpack observations, canyon road traction/closures, or Cirque-1 forecast verification.
---

# Cirque Mountain Weather Skill

Use the `cirque` MCP server's read-only tools, resources, and prompts to answer mountain weather and ski-trip questions accurately without fabricating numbers.

## Workflow

1. **Discover Resorts:** Call `search_resorts` (or read `cirque://resorts/catalog`) to resolve resort slugs (`alta`, `jackson-hole`, `chamonix`, `niseko`, etc.).
2. **Fetch Forecast:** Call `get_resort_forecast` for the target slug. Always report:
   - Elevation band (`Base`, `Mid`, `Summit`)
   - Calibrated snowfall range (`p10`, `p50`, `p90`) rather than a single false-precision point
   - Snow-to-liquid ratio (`SLR`) / snow quality, freezing level, and ridge wind scour
   - Model provenance (`HRRR`, `NBM`, `ECMWF IFS`, `GFS`, `ICON`, `GEM`, `JMA`)
3. **Ground Truth & Travel:** Call `get_resort_observations` for live USDA SNOTEL snow depth/SWE and `get_travel_corridor` (e.g. `little-cottonwood-canyon`, `big-cottonwood-canyon`, `i-70-vail-pass`) when canyon access matters.
4. **Track Record:** Call `get_resort_track_record` when asked how reliable the forecast is at a resort. Always report `truthNote`; an estimate is not a measurement.
5. **LLM-Native Web Endpoints:** Any `https://cirque.ski` route also serves `.md` and `.json` directly (e.g., `https://cirque.ski/forecast/alta.md`, `https://cirque.ski/research.md`, `https://cirque.ski/llms.txt`).
