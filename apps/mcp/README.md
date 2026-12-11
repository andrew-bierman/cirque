# Cirque MCP

Read-only MCP server for Cirque. It calls the same public read API used by other Cirque clients; it does not fetch agency APIs directly, require a UDOT key, or manage data on a user's behalf. Users do not supply keys. The remote entry point is a stateless Cloudflare Worker using [Cloudflare's Agents MCP handler](https://developers.cloudflare.com/agents/model-context-protocol/guides/remote-mcp-server/) (MIT) and the official MCP TypeScript SDK (Apache-2.0). Both transports use the same tool definitions.

## Cloudflare Worker

```sh
npm --prefix apps/mcp ci
npm --prefix apps/mcp run dev
```

Connect a native MCP client to `http://localhost:8787/mcp` using Streamable HTTP. For a deployed copy, use that Worker's actual HTTPS URL plus `/mcp`; this repository does not claim a live MCP endpoint or marketplace registration. Cloudflare account access is needed only by the operator if deploying, not by clients or upstream readers.

The Worker has no session storage, Durable Object, or secret binding. `CIRQUE_API_ORIGIN` is a server-selected public API origin, not a caller-supplied value. It accepts one JSON-RPC message per request, caps bodies at 16 KiB, rejects cross-origin browser requests, and uses Cloudflare's per-IP rate-limit binding (60 requests per minute per location, approximate). Pick an unused rate-limit namespace ID in your Cloudflare account before deploying. Remote legacy HTTP clients are supported for ordinary stateless calls; long-lived sessions and SSE subscriptions are not offered.

## Optional local stdio setup

Install Node.js 22+ (with npm) and Bun, then run:

```sh
npm --prefix apps/mcp ci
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

| Tool | Input | Evidence |
| --- | --- | --- |
| `search_resorts` | `query` | Cirque search results, including curated resort slugs |
| `get_resort_forecast` | `resort` slug | Modeled storm briefing and forecast provenance; response source links the full forecast |
| `get_resort_observations` | `resort` slug | Nearby station measurements and timestamps, not necessarily a resort's published snowfall |
| `get_travel_corridor` | `corridor` ID | The API's separate road, traction and closure evidence; initial targets include `little-cottonwood-canyon` and `big-cottonwood-canyon` |

Every result identifies the Cirque API URL and retrieval time; that timestamp does **not** refresh an upstream observation. Missing or invalid travel data means **unknown**, not open or unrestricted. Travel support appears only when the selected API has the corridor route and data configured. Follow official signs and directions in the canyon.

From the repo root, run `npm --prefix apps/mcp run typecheck`, `npm --prefix apps/mcp test`, and `npm --prefix apps/mcp run test:worker`. The tests launch the real stdio server or a local workerd instance with a disposable fixture API. Local results do not establish deployed availability or account limits.
