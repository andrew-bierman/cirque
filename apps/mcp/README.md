# Cirque MCP

Read-only MCP server for Cirque. It calls the same public read API used by other Cirque clients; it does not fetch agency APIs directly, require a UDOT key, or manage data on a user's behalf.

## Local stdio setup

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

By default the server reads `https://api.cirque.ski`. To exercise a development API, set the client's local `CIRQUE_API_ORIGIN` environment variable to an HTTPS origin or an HTTP loopback origin (for example, `http://127.0.0.1:8787`). Do not add a path or credentials. Only stdio is provided here; there is no hosted MCP URL or marketplace registration.

| Tool | Input | Evidence |
| --- | --- | --- |
| `search_resorts` | `query` | Cirque search results, including curated resort slugs |
| `get_resort_forecast` | `resort` slug | Modeled storm briefing and forecast provenance; response source links the full forecast |
| `get_resort_observations` | `resort` slug | Nearby station measurements and timestamps, not necessarily a resort's published snowfall |
| `get_travel_corridor` | `corridor` ID | The API's separate road, traction and closure evidence; initial targets include `little-cottonwood-canyon` and `big-cottonwood-canyon` |

Every result identifies the Cirque API URL and retrieval time; that timestamp does **not** refresh an upstream observation. Missing or invalid travel data means **unknown**, not open or unrestricted. Travel support appears only when the selected API has the corridor route and data configured. Follow official signs and directions in the canyon.

From the repo root, run `npm --prefix apps/mcp run typecheck` and `npm --prefix apps/mcp test`. The tests launch the real stdio server with a disposable fixture API.
