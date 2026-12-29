import { Elysia, status, t } from "elysia";
import type { FetcherLike } from "../pipeline/fetch-types";
import type { RuntimeDeps } from "../types";
import { createCaltransProvider } from "../services/travel-caltrans";
import { respondWithConditionalJson } from "./http-cache";
import { getRequestRuntime } from "./runtime";
import {
  corridors,
  createCdotProvider,
  createUdotProvider,
  type TravelProvider,
} from "../services/travel-status";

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
          payload: { corridors },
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
        const corridor = corridors.find(({ id }) => id === params.id);
        if (!corridor) return status(404, { error: "No travel provider configured for this corridor" });
        set.headers["Cache-Control"] = "no-store";
        const provider = providers[corridor.provider];
        if (!provider) return status(503, { error: "Travel provider unavailable" });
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
