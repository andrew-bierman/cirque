import type { CompareResortItem, Resort } from "@cirque/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { queryCollectionOptions } from "@tanstack/query-db-collection";
import { createCollection } from "@tanstack/react-db";
import { fetchCompare, fetchDashboard, fetchResorts } from "./api";
import { QUERY_CACHE_MAX_AGE_MS } from "./query-persistence";

export interface CirqueCollections {
  compareResorts: ReturnType<typeof createCompareResortsCollection>;
  dashboardLeaders: ReturnType<typeof createDashboardLeadersCollection>;
  resortsCatalog: ReturnType<typeof createResortsCatalogCollection>;
}

function createCompareResortsCollection(queryClient: QueryClient) {
  return createCollection(
    queryCollectionOptions({
      queryKey: ["compare"],
      queryFn: ({ signal }) => fetchCompare({ signal }),
      select: (result): CompareResortItem[] => result.data,
      queryClient,
      getKey: (item: CompareResortItem) => item.slug,
      staleTime: 1000 * 60 * 10,
      gcTime: QUERY_CACHE_MAX_AGE_MS,
      networkMode: "offlineFirst",
    }),
  );
}

function createDashboardLeadersCollection(queryClient: QueryClient) {
  return createCollection(
    queryCollectionOptions({
      queryKey: ["dashboard"],
      queryFn: ({ signal }) => fetchDashboard({ signal }),
      select: (result): CompareResortItem[] => result.data.leaders,
      queryClient,
      getKey: (item: CompareResortItem) => item.slug,
      staleTime: 1000 * 60 * 5,
      gcTime: QUERY_CACHE_MAX_AGE_MS,
      networkMode: "offlineFirst",
    }),
  );
}

function createResortsCatalogCollection(queryClient: QueryClient) {
  return createCollection(
    queryCollectionOptions({
      queryKey: ["resorts"],
      queryFn: ({ signal }) => fetchResorts({ signal }),
      select: (result): Resort[] => result.data,
      queryClient,
      getKey: (item: Resort) => item.slug,
      staleTime: 1000 * 60 * 30,
      gcTime: QUERY_CACHE_MAX_AGE_MS,
      networkMode: "offlineFirst",
    }),
  );
}

const collectionsByClient = new WeakMap<QueryClient, CirqueCollections>();

/**
 * Returns memoized TanStack DB reactive collections bound to the given QueryClient.
 * Safe for SSR (isolated per request QueryClient) and client offline persistence.
 */
export function getCirqueCollections(queryClient: QueryClient): CirqueCollections {
  let collections = collectionsByClient.get(queryClient);
  if (!collections) {
    collections = {
      compareResorts: createCompareResortsCollection(queryClient),
      dashboardLeaders: createDashboardLeadersCollection(queryClient),
      resortsCatalog: createResortsCatalogCollection(queryClient),
    };
    collectionsByClient.set(queryClient, collections);
  }
  return collections;
}
