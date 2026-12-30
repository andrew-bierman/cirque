import { Elysia, t } from "elysia";
import type { FetcherLike } from "../pipeline/fetch-types";
import type { RuntimeDeps } from "../types";
import { createCaltransProvider } from "../services/travel-caltrans";
import { errorResponse, respondWithConditionalJson } from "./http-cache";
import { getRequestRuntime } from "./runtime";
import {
  corridors,
  createCdotProvider,
  createUdotProvider,
  type Corridor,
  type TravelProvider,
  type TravelResult,
} from "../services/travel-status";
import type { Env } from "../types";

const CORRIDOR_BY_ID = new Map<string, Corridor>(
  corridors.map((corridor) => [corridor.id, corridor]),
);
const CORRIDORS_LIST_PAYLOAD = { corridors };
const DEFAULT_TRAVEL_COALESCE_SCOPE = {};

function travelCoalesceKey(corridorId: string, env: Env): string {
  return `${corridorId}|${env.ENVIRONMENT ?? ""}|${env.UDOT_BULLETIN_CANARY ?? ""}|${env.CALTRANS_CHAIN_CANARY ?? ""}`;
}

export function createTravelRouter(deps?: RuntimeDeps) {
  // Wrap global fetch so Cloudflare Workers never throws Illegal invocation when unbound.
  const fetcher: FetcherLike = deps?.fetchFn ?? ((input, init) => fetch(input, init));
  const providers: Record<string, TravelProvider> = {
    udot: createUdotProvider(fetcher),
    caltrans: createCaltransProvider(fetcher),
    cdot: createCdotProvider(fetcher),
  };
  const inFlightReads = new WeakMap<object, Map<string, Promise<TravelResult>>>();

  const readCoalesced = (
    provider: TravelProvider,
    corridor: Corridor,
    env: Env,
  ): Promise<TravelResult> => {
    const scope: object = env.FORECAST_BUCKET ?? DEFAULT_TRAVEL_COALESCE_SCOPE;
    let scopeMap = inFlightReads.get(scope);
    if (!scopeMap) {
      scopeMap = new Map();
      inFlightReads.set(scope, scopeMap);
    }
    const key = travelCoalesceKey(corridor.id, env);
    const existing = scopeMap.get(key);
    if (existing) {
      return existing;
    }
    const pending = provider.read(corridor, env).finally(() => {
      if (scopeMap.get(key) === pending) {
        scopeMap.delete(key);
      }
    });
    scopeMap.set(key, pending);
    return pending;
  };

  return new Elysia({ prefix: "/v1/travel", aot: false })
    .get(
      "/corridors",
      ({ request, set }) =>
        respondWithConditionalJson({
          request,
          set,
          payload: CORRIDORS_LIST_PAYLOAD,
          cacheControl: "public, max-age=3600, stale-while-revalidate=86400",
        }),
      {
        detail: {
          summary: "List supported mountain travel corridors",
          description:
            "Returns all curated canyon and mountain pass travel corridors monitored by Cirque.",
          tags: ["Travel"],
        },
      },
    )
    .get(
      "/corridors/:id",
      ({ params, set }) => {
        const corridor = CORRIDOR_BY_ID.get(params.id);
        if (!corridor) {
          return errorResponse(set, 404, {
            error: "No travel provider configured for this corridor",
            corridor: params.id,
          });
        }
        set.headers["Cache-Control"] = "no-store";
        const provider = providers[corridor.provider];
        if (!provider) return errorResponse(set, 503, { error: "Travel provider unavailable" });
        return readCoalesced(provider, corridor, getRequestRuntime().env);
      },
      {
        params: t.Object({
          id: t.String({
            description: "Corridor identifier (e.g. little-cottonwood-canyon)",
          }),
        }),
        detail: {
          summary: "Read live travel status for a mountain corridor",
          description:
            "Returns road conditions, traction orders, active closures, and weather alerts for a supported corridor.",
          tags: ["Travel"],
        },
      },
    );
}
