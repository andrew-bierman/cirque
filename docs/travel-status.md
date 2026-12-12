# Canyon travel status

Cirque expects public, keyless sources: no paid data, accounts, or provider
keys. The API exposes source-qualified travel responses for these Utah corridors:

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

## California: I-80 Donner Summit pilot

`GET /v1/travel/corridors/donner-pass-i80` checks four **Caltrans District 3
chain-control points**, not all of I-80: Kingvale east/west (absolute mileposts
170.57/170.37), and Donner Lake Interchange east/west (180.12/180.95). The
provider also matches the exact published equipment IDs and rejects duplicate
IDs, out-of-service equipment, or differing milepost, route, district or
direction. Only fresh explicit R-1/R-2/R-3 point codes can report
`traction.status=required`, scoped to sampled points. R-0 observations never
clear the corridor; hold, truck-only, and closure codes remain raw point
evidence, not a confirmed closure or an instruction for every vehicle.
Official signs and [Caltrans QuickMap](https://quickmap.dot.ca.gov/) take priority.

[Caltrans CWWP2's chain-control page](https://cwwp2.dot.ca.gov/chain-controls.html)
offers the [District 3 JSON](https://cwwp2.dot.ca.gov/data/d3/cc/ccStatusD03.json)
over HTTPS for application integration without charge, with listed one-minute
updates. [Conditions of use](https://dot.ca.gov/conditions-of-use) provide
general public-domain guidance subject to exceptions and disclaim completeness,
accuracy and endorsement; Cirque uses only attributed structured Caltrans data,
not third-party material. See its [field descriptions](https://cwwp2.dot.ca.gov/documentation/cc/cc-field-description.html)
and [code chart](https://cwwp2.dot.ca.gov/documentation/cc/cc-chart.html).

Source freshness is measured from the point's last record timestamp, translated
from Pacific wall time to UTC, not the older timestamp when a sign last changed.
Ambiguous DST wall times, future timestamps, and records older than five minutes
cannot establish a requirement. This canary does not parse road weather, travel
alerts or closures from the point feed.

In the default path the API **only reads** `travel/caltrans/d3-chain-controls.json`
from the existing R2 binding. It never sends client-triggered requests to
Caltrans in production. No refresh or snapshot upload is installed by this
change: qualify a single controlled publisher that respects the one-minute source
cadence and leaves failures unknown before enabling live production data. For a
keyless local smoke use `ENVIRONMENT=development` and
`CALTRANS_CHAIN_CANARY=true`; this coalesces public feed reads per instance. A
local route smoke on December 11, 2026 at 21:23 UTC returned four scoped R-0
point records updated at 21:21:02 UTC and correctly reported corridor traction
and closure unknown. It does not establish current road status today.

The offline API suite exercises the Donner route with serialized snapshots
through a test double for the R2 binding. It covers missing, malformed,
oversized and stale snapshots, opposing checkpoint directions, and zero
upstream calls with production settings.
