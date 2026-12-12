import { QueryClient } from "@tanstack/react-query";
import { Navigate, createRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { RefreshCw } from "lucide-react";
import { useEffect } from "react";
import { routeTree } from "./routeTree.gen";

const CHUNK_LOAD_ERROR_PATTERN =
  /Failed to fetch dynamically imported module|Importing a module script failed|Loading chunk .* failed/i;
const CHUNK_RELOAD_KEY = "cirque:chunk-reload";
const CHUNK_RELOAD_WINDOW_MS = 15_000;

let preloadListenerRegistered = false;

export function isChunkLoadError(err: unknown): boolean {
  if (!err) {
    return false;
  }
  const message =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : typeof err === "object" &&
            "message" in err &&
            typeof (err as { message: unknown }).message === "string"
          ? (err as { message: string }).message
          : "";
  return CHUNK_LOAD_ERROR_PATTERN.test(message);
}

export function tryChunkReload(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    const lastReload = window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
    if (lastReload && Date.now() - Number(lastReload) < CHUNK_RELOAD_WINDOW_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // Ignore sessionStorage restrictions and proceed to reload once.
  }
  window.location.reload();
  return true;
}

export function DefaultRouterErrorComponent({ error }: { error: unknown }) {
  const chunkError = isChunkLoadError(error);

  useEffect(() => {
    if (chunkError) {
      tryChunkReload();
    }
  }, [chunkError]);

  const message = chunkError
    ? "A newer deploy of Cirque is live. Reload to fetch the latest forecast view."
    : error instanceof Error && error.message
      ? error.message
      : "An unexpected error occurred while loading this page.";

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4 py-12">
      <div className="cirque-glass w-full max-w-md space-y-4 p-6 text-center">
        <div className="space-y-1.5">
          <h1 className="text-lg font-semibold tracking-tight text-ink">
            {chunkError ? "Update available" : "Unable to load view"}
          </h1>
          <p className="text-sm text-ink-muted">{message}</p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (typeof window !== "undefined") {
              window.location.reload();
            }
          }}
          className="inline-flex h-9 items-center justify-center gap-2 rounded-full bg-glacier px-4 text-xs font-semibold text-white shadow-xs transition-opacity duration-150 hover:opacity-92 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Reload page</span>
        </button>
      </div>
    </div>
  );
}

export function getRouter() {
  if (typeof window !== "undefined" && !preloadListenerRegistered) {
    preloadListenerRegistered = true;
    window.addEventListener("vite:preloadError", (event) => {
      event.preventDefault();
      tryChunkReload();
    });
  }

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: "intent",
    scrollRestoration: true,
    defaultNotFoundComponent: () => <Navigate to="/" replace />,
    defaultErrorComponent: DefaultRouterErrorComponent,
  });

  setupRouterSsrQueryIntegration({
    router,
    queryClient,
    wrapQueryClient: false,
  });

  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
