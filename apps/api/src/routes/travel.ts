import { Elysia, status } from "elysia";
import type { RuntimeDeps } from "../types";
import { createCaltransProvider } from "../services/travel-caltrans";
import { getRequestRuntime } from "./runtime";
import {
  corridors,
  createCdotProvider,
  createUdotProvider,
  type TravelProvider,
} from "../services/travel-status";

export function createTravelRouter(deps?: RuntimeDeps) {
  const providers: Record<string, TravelProvider> = {
    udot: createUdotProvider(deps?.fetchFn ?? fetch),
    caltrans: createCaltransProvider(deps?.fetchFn ?? fetch),
    cdot: createCdotProvider(),
  };
  return new Elysia()
    .get("/v1/travel/corridors", () => ({ corridors }))
    .get("/v1/travel/corridors/:id", ({ params, set }) => {
    const corridor = corridors.find(({ id }) => id === params.id);
    if (!corridor) return status(404, { error: "No travel provider configured for this corridor" });
    set.headers["Cache-Control"] = "no-store";
    const provider = providers[corridor.provider];
    if (!provider) return status(503, { error: "Travel provider unavailable" });
    return provider.read(corridor, getRequestRuntime().env);
  });
}
