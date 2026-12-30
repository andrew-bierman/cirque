import { Elysia, t } from "elysia";
import type { FetcherLike } from "../pipeline/fetch-types";
import type { RuntimeDeps } from "../types";
import { createCaltransProvider } from "../services/travel-caltrans";
import {
  errorResponse,
  markImmutableJsonPayload,
  respondWithConditionalJson,
} from "./http-cache";
import { getRequestRuntime } from "./runtime";
import {
  corridors,
  createCdotProvider,
  createUdotProvider,
  type Corridor,
  type TravelProvider,
} from "../services/travel-status";

const CORRIDOR_BY_ID = new Map<string, Corridor>(
  corridors.map((corridor) => [corridor.id, corridor]),
);
const CORRIDORS_LIST_PAYLOAD = { corridors };
markImmutableJsonPayload(CORRIDORS_LIST_PAYLOAD);

export function createTravelRouter(deps?: RuntimeDeps) {
  // Wrap global fetch so Cloudflare Workers never throws Illegal invocation when unbound.
  const fetcher: FetcherLike = deps?.fetchFn ?? ((input, init) => fetch(input, init));
  const providers: Record<string, TravelProvider> = {
    udot: createUdotProvider(fetcher),
    caltrans: createCaltransProvider(fetcher),
    cdot: createCdotProvider(fetcher),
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
        return provider.read(corridor, getRequestRuntime().env);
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
