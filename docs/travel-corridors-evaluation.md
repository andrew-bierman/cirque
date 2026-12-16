# Keyless Ski-Access Road Corridors Evaluation (Issue #66)

Evaluated **CDOT (I-70)** and **WSDOT (I-90 / SR-542)** against Issue #66's strict keyless, timestamped public feed policy (`2026-12-16T09:42Z` UTC).

## Live Probe Receipts

| Agency / Corridor | Probed Endpoint | HTTP Result | Keyless? | Decision |
| --- | --- | --- | --- | --- |
| **CDOT (I-70)** | `https://data.cotrip.org/api/v1/roadConditions` | `HTTP/2 403` (`Not Authorized`) | No (COtrip API key required) | **Hold** — requires agency key approval per Issue #66 |
| **WSDOT (I-90 / SR-542)** | `https://wsdot.wa.gov/Traffic/api/MountainPassConditions/MountainPassConditionsREST.svc/GetMountainPassConditionsAsJson` | `HTTP/1.1 401 Unauthorized` (`The supplied access code was missing or invalid`) | No (WSDOT Traveler API access code required) | **Hold** — requires agency key approval per Issue #66 |
| **WSDOT Web Shell** | `https://wsdot.com/travel/real-time/mountainpasses` | `HTTP/1.1 200 OK` (`Content-Length: 8066`, `Last-Modified: Thu, 19 Nov 2026 20:04:19 GMT`) | Static JS shell only | **Hold** — no server-rendered timestamped pass observations |

## Conclusion

Per Issue #66 (*"Default to keyless public/open feeds... A free agency key, if unavoidable, is a separate discussion and requires approval before adoption"*), neither CDOT nor WSDOT qualifies as a keyless feed. Existing keyless corridors (`donner-pass-i80`, `little-cottonwood-canyon`, `big-cottonwood-canyon`) remain unchanged and fail-closed.
