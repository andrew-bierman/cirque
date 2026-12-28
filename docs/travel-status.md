# Canyon travel status

Cirque expects public, keyless sources: no paid data, accounts, or provider
keys. `GET /v1/travel/corridors` lists all supported corridors, and the API
exposes source-qualified travel responses for Utah, California, and Colorado:

- `GET /v1/travel/corridors/little-cottonwood-canyon` (Utah SR-210)
- `GET /v1/travel/corridors/big-cottonwood-canyon` (Utah SR-190)
- `GET /v1/travel/corridors/donner-pass-i80` (California I-80 Donner Summit)
- `GET /v1/travel/corridors/i-70-vail-pass` (Colorado I-70 Vail Pass & Eisenhower-Johnson Tunnel)

An unsupported ID returns 404. A known corridor can return 200 with independent
unknown statuses and official links for road weather, traction, closures and
notices. An empty or unavailable feed is never proof that a road is open.
`checkedAt` is evaluation time, not source update time; missing
`source.updatedAt` remains null. Never treat an unknown order as inactive.
Follow on-site signs and instructions.

## Utah source qualification

| Data | Public source | What Cirque can verify |
| --- | --- | --- |
| Corridor travel times (`road`) | [UDOT Roads to Recreation Public View](https://services.arcgis.com/pA2nEVnB6tquxgOW/arcgis/rest/services/Roads_To_Recreation_Data_Public_View/FeatureServer/0) (embedded on [UDOT Cottonwood Canyons](https://cottonwoodcanyons.udot.utah.gov/road-information/)) | Keyless, `access: public`, UDOT GIS informational use. Returns directional (`Up` / `Down`) live travel times, free-flow baselines, and `LATEST_LOCAL_DATETIME` epoch-ms timestamps for SR-210 and SR-190. Cached in R2 (`travel/udot/cottonwood-travel-times.json`) with a 30-minute freshness gate. |
| Closures & traffic events (`closure`, `alerts`, `traction`) | [UDOT Traffic Events View](https://services.arcgis.com/pA2nEVnB6tquxgOW/arcgis/rest/services/Traffic_Events_View/FeatureServer/0) & [NWS UTZ111 Alerts](https://api.weather.gov/alerts/active?zone=UTZ111) | Keyless public ArcGIS view (`LastUpdated` UTC) + NOAA/NWS public-domain zone alerts (`UTZ111` Wasatch Mountains South of I-80). Reports active full/directional closures, active traction-law events, and weather alerts. Never infers `open` or `not_required` from empty results. |
| Traction bulletin (canary) | [UDOT Traffic restrictions](https://www.udottraffic.utah.gov/roadrestrictions) | UDOT embeds a freely readable published CSV bulletin, but rows lack update times. A local-only compatibility canary (`UDOT_BULLETIN_CANARY=true`) can parse the row without credentials; even then `status` stays `unknown`. |

### Utah source & verification receipts (2026-12-19)

- `Roads_To_Recreation_Data_Public_View/FeatureServer/0` (ArcGIS item `78b9a12515bf4f1a9f086f04e96ab4d5`, `access: public`, `owner: UDOT_Admin`): verified live read on `2026-12-19T15:27Z` returning 11 Cottonwood Canyon directional routes (SR-210 Up/Down, SR-190 Up/Down) with `LATEST_LOCAL_DATETIME: 1797693300000` (`2026-12-19T15:15:00Z`). Recorded fixture: `apps/api/tests/fixtures/travel/udot-rtr-cottonwood.json`.
- `Traffic_Events_View/FeatureServer/0`: verified live read on `2026-12-19T15:30Z` returning `HTTP 200` with timestamped `LastUpdated` fields. Recorded fixture: `apps/api/tests/fixtures/travel/udot-traffic-events.json`.
- `api.weather.gov/alerts/active?zone=UTZ111` (verified via `/points/40.5885,-111.6448` and `/points/40.6197,-111.5919`): verified live read on `2026-12-19T15:30Z` returning `HTTP 200`. Recorded fixture: `apps/api/tests/fixtures/travel/nws-utz111-alerts.json`.
- `udottraffic.utah.gov/robots.txt`: disallows `/list/GetData/` and `/map/map*/`; Cirque does not call disallowed endpoints.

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
cannot establish a requirement. The chain-control feed does not cover road
weather or closures; weather alerts (`alerts`) are sourced separately from the
keyless NOAA/NWS public-domain zone feed
`https://api.weather.gov/alerts/active?zone=CAZ072,CAZ133` (verified via
`/points/` for Kingvale & Donner Summit `CAZ133` and Donner Lake Interchange
`CAZ072`), cached in R2 (`travel/caltrans/nws-donner-alerts.json`) with a
30-minute freshness gate and scheduled refresh alongside the chain snapshot.
Active non-expired zone alerts return `alerts.status: "reported"`, while empty
snapshots remain `status: "unknown"` (`no_active_alerts_reported`).

In the default path the API reads `travel/caltrans/d3-chain-controls.json` from
the existing `FORECAST_BUCKET` R2 binding. When no fresh checkpoint is cached in
R2, `createCaltransProvider` triggers a coalesced R2-backed refresh
(`refreshCaltransChainSnapshot`, throttled to once per 60 seconds per instance)
alongside the scheduled `TRAVEL_REFRESH_CRON` refresh, leaving failures unknown.
For a keyless local smoke bypassing R2, use `ENVIRONMENT=development` and
`CALTRANS_CHAIN_CANARY=true`; this coalesces public feed reads per instance. A
local route smoke on December 11, 2026 at 21:23 UTC returned four scoped R-0
point records updated at 21:21:02 UTC and correctly reported corridor traction
and closure unknown. It does not establish current road status today.

The offline API suite exercises the Donner route with serialized snapshots
through a test double for the R2 binding. It covers missing, malformed,
oversized and stale snapshots, opposing checkpoint directions, and zero
upstream calls with production settings.

## Colorado: I-70 Vail Pass & Eisenhower-Johnson Tunnel

`GET /v1/travel/corridors/i-70-vail-pass` is registered with the `cdot`
provider (`createCdotProvider`). Because no qualified keyless public machine
feed is currently installed for Colorado DOT (`COtrip`), `road`, `traction`,
and `closure` return `status: "unknown"` with `reason: "no_qualified_keyless_feed"`
and official `cotrip.org` links (`/list/conditions`, `/list/chain-laws`,
`/list/closures`).

Weather alerts (`alerts`) use the keyless, public-domain NOAA/NWS forecast zone
feed `https://api.weather.gov/alerts/active?zone=COZ034` (verified via
`/points/39.5303,-106.2170` for Vail Pass and `/points/39.6805,-105.9154` for
Eisenhower-Johnson Tunnel), cached in R2 (`travel/cdot/nws-coz034-alerts.json`)
with a 30-minute freshness gate and scheduled refresh alongside UDOT and
Caltrans. Active, non-expired zone alerts return `alerts.status: "reported"`;
empty snapshots remain `status: "unknown"` (`no_active_alerts_reported`) and
never imply an all-clear.
