# Canyon travel status

Cirque expects public, keyless sources: no paid data, accounts, or provider
keys. API clients and MCP share the same source-qualified travel response:

- `GET /v1/travel/corridors/little-cottonwood-canyon` (Utah SR-210)
- `GET /v1/travel/corridors/big-cottonwood-canyon` (Utah SR-190)

An unsupported ID returns 404. A known corridor can return 200 with independent
unknown statuses and official links for road weather, traction, closures and
notices. An empty or unavailable feed is never proof that a road is open.
`checkedAt` is evaluation time, not source update time; missing
`source.updatedAt` remains null. Never treat an unknown order as inactive.
Follow on-site signs and instructions.

## Utah source qualification

| Data | Public source | What Cirque can verify |
| --- | --- | --- |
| Road weather | [UDOT Traffic conditions](https://www.udottraffic.utah.gov/roadconditions) | Link-through. The documented API requires a key; the page's data-table backend has no documented reuse/stability contract. No keyed or internal endpoint is called. |
| Traction | [UDOT Traffic restrictions](https://www.udottraffic.utah.gov/roadrestrictions) | UDOT embeds a freely readable published bulletin, but rows lack update times. A local-only compatibility canary can parse the row without credentials; even then `status` stays `unknown`. |
| Closures and road alerts | [UDOT Cottonwood Canyons](https://cottonwoodcanyons.udot.utah.gov/road-information/) | Link-through to source notices. Nothing is inferred from absent/stale text, and the keyed UDOT Events/Alerts API is not called. |

To test the bulletin in a **local** Worker only, set `ENVIRONMENT=development`
and `UDOT_BULLETIN_CANARY=true`. The canary fetches one public CSV snapshot
per minute per instance, shared across the two Utah corridors. It is disabled
by default and cannot be enabled in production by the canary flag alone.
Confirm permitted automated reuse and publish/update semantics before adding
a production bulletin integration; a browser-accessible page is not a stable
API or automatic license. `publishedOrder` is evidence, not confirmed live
status. Source links work even where no public machine feed qualifies.

Another region adds corridor metadata and a `TravelProvider`. Verify each
region's reuse terms, capabilities and timestamps independently; e.g.,
[Caltrans CWWP2](https://cwwp2.dot.ca.gov/index.html) documents California
chain controls, which are not Utah traction orders. Retain the existing
Cirque forecast and resort observations separately from road conditions.

Run `bun --cwd apps/api test` for the offline route and source fixtures.
