# Cirque Mountain Weather Extension

Use the `cirque` MCP server (`https://mcp.cirque.ski/mcp`) for mountain snowfall forecasts, SNOTEL observations, and canyon travel corridors.

- Always distinguish modeled forecasts (`get_resort_forecast`) from station ground truth (`get_resort_observations`) and road/traction status (`get_travel_corridor`).
- Report elevation-band differences (Base / Mid / Summit) and `p10`-`p90` uncertainty ranges rather than a single deterministic number when planning powder days.
- Read `cirque://accuracy/summary` or `cirque://research/paper` for cirque-3.0-conus / cirque-3.0-global benchmarks and methodology.
