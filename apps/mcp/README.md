# Cirque MCP

Read-only MCP server for Cirque. It calls the same public read API used by other Cirque clients; it does not fetch agency APIs directly, require a UDOT key, or manage data on a user's behalf. Users do not supply keys. The remote entry point is a stateless Cloudflare Worker using [Cloudflare's Agents MCP handler](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/) (MIT) and the official MCP TypeScript SDK (Apache-2.0). Both transports use the same tool definitions.

## Cloudflare Worker

```sh
npm --prefix apps/mcp ci --ignore-scripts
npm --prefix apps/mcp run dev
```

Connect a native MCP client to the hosted Streamable HTTP endpoint `https://mcp.cirque.ski/mcp` (or `http://localhost:8787/mcp` when running locally with `wrangler dev`). Cloudflare account access is needed only by the operator if deploying, not by clients or upstream readers.

The local HTTP tests use the official MCP TypeScript SDK client. Other clients need support for custom, unauthenticated Streamable HTTP servers. Use the stdio setup below for clients that support local MCP processes.

The Worker has no session storage, Durable Object, or secret binding. `CIRQUE_API_ORIGIN` is a server-selected public API origin, not a caller-supplied value. It accepts one JSON-RPC message per request, caps bodies at 16 KiB, rejects cross-origin browser requests, and uses Cloudflare's per-IP rate-limit binding (60 requests per minute per location, approximate). Pick an unused rate-limit namespace ID in your Cloudflare account before deploying. Remote legacy HTTP clients are supported for ordinary stateless calls; long-lived sessions and SSE subscriptions are not offered.

Workers Free allows 100,000 requests per day per account, 10 ms of CPU per HTTP request, and 50 subrequests per invocation. The [Workers Free platform limits](https://developers.cloudflare.com/workers/platform/limits/) apply separately from the [rate-limit binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). A Worker-generated 429 still uses an invocation, and the per-location binding can allow bursts above its configured threshold.

## Optional local stdio setup

Install Node.js 22+ (with npm) and Bun, then run:

```sh
npm --prefix apps/mcp ci --ignore-scripts
bun apps/mcp/src/index.ts
```

Use an absolute checkout path in an MCP client:

```json
{
  "mcpServers": {
    "cirque": {
      "command": "bun",
      "args": ["/absolute/path/to/cirque/apps/mcp/src/index.ts"]
    }
  }
}
```

By default the server reads `https://api.cirque.ski`. To exercise a development API, set the client's local `CIRQUE_API_ORIGIN` environment variable to an HTTPS origin or an HTTP loopback origin (for example, `http://127.0.0.1:8787`). Do not add a path or credentials.

## Tools

| Tool | Input | Evidence |
| --- | --- | --- |
| `search_resorts` | `query` | Cirque search results, including curated resort slugs |
| `get_resort_forecast` | `resort` slug | Modeled storm briefing and forecast provenance; compact elevation-band summary in `_meta.bands` for the forecast card widget |
| `get_resort_track_record` | `resort` slug | Up to 14 recent 24-hour forecasts beside the snow that fell, and what it was compared with |
| `get_resort_observations` | `resort` slug | Nearby station measurements and timestamps, not necessarily a resort's published snowfall |
| `get_travel_corridor` | `corridor` ID | The API's separate road, traction, closure, and alert evidence for `donner-pass-i80`, `little-cottonwood-canyon`, `big-cottonwood-canyon`, and `i-70-vail-pass` |
| `get_snow_dashboard` | optional `slugs` (CSV or array), `limit` (1–100) | Ranked snowfall forecast dashboard across tracked resorts |

## Resources

| Resource URI | MIME Type | Description |
| --- | --- | --- |
| `cirque://accuracy/summary` | `application/json` | Live operational verification ledger plus holdout benchmarks for `cirque-3.0-conus` and `cirque-3.0-global` |
| `cirque://resorts/catalog` | `application/json` | Ranked resort dashboard summary with slugs, regions, and 7-day snow totals |
| `cirque://research/paper` | `text/markdown` | Links and summary for the Cirque white paper, CirqueBench datasets, and `.md`/`.json` LLM endpoints |
| `ui://widget/forecast-card.html` | `text/html+skybridge` | Interactive Base, Mid, and Summit snowfall card widget (ChatGPT Apps SDK) |
| `ui://widget/snow-dashboard.html` | `text/html+skybridge` | Ranked storm snowfall leaderboard widget (ChatGPT Apps SDK) |

## Resource Templates

| URI Template | MIME Type | Description |
| --- | --- | --- |
| `cirque://resorts/{slug}/forecast` | `application/json` | Elevation-calibrated snowfall quantiles and storm briefing for any tracked resort slug (supports slug completion) |
| `cirque://resorts/{slug}/observations` | `application/json` | Nearby USDA SNOTEL / GHCN station observations for a tracked resort slug (supports slug completion) |
| `cirque://corridors/{corridor}` | `application/json` | Sourced road, traction, closure, and alert status for `donner-pass-i80`, `little-cottonwood-canyon`, `big-cottonwood-canyon`, and `i-70-vail-pass` (supports corridor completion) |

## Prompts

| Prompt | Arguments | Description |
| --- | --- | --- |
| `plan-powder-trip` | `region`, optional `days` | Find the best upcoming storm window and canyon road status for a ski region |
| `compare-resorts` | `resorts` | Compare snowfall, snow quality, wind scour, and elevation bands across resorts |
| `explain-forecast-physics` | `resort` | Break down NWP model spread, 700 hPa DGZ, SLR, and SNOTEL observations for a resort |

Every result identifies the Cirque API URL and retrieval time; that timestamp does **not** refresh an upstream observation. Missing or invalid travel data means **unknown**, not open or unrestricted. Travel support appears only when the selected API has the corridor route and data configured. Follow official signs and directions in the canyon.

Both transports cap the Cirque API response body at 512 KiB and the JSON tool payload (including `_meta`) at 32 KiB before MCP framing. A response that exceeds either bound yields `response_too_large`, with unknown evidence for a travel corridor.

From the repo root, run `npm --prefix apps/mcp run typecheck`, `npm --prefix apps/mcp test`, and `npm --prefix apps/mcp run test:worker`. The tests launch the real stdio server or a local workerd instance with a disposable fixture API. Local results do not establish deployed availability or account limits.
