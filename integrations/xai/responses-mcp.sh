#!/usr/bin/env bash
set -euo pipefail

curl -sS https://api.x.ai/v1/responses \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer ${XAI_API_KEY:?Set XAI_API_KEY}" \
  -d '{
    "model": "grok-4.3",
    "tools": [
      {
        "type": "mcp",
        "server_url": "https://mcp.cirque.ski/mcp",
        "server_label": "cirque",
        "server_description": "Elevation-calibrated mountain snowfall forecasts, USDA SNOTEL observations, and canyon travel corridors"
      }
    ],
    "input": "Which tracked resorts have the most upcoming 48h snowfall on Cirque?"
  }'
