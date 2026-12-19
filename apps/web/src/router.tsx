import { DefaultNotFoundComponent } from "@/components/not-found-page";
import { DefaultRouterErrorComponent } from "@/components/router-error-boundary";
import { tryChunkReload } from "@/lib/chunk-reload";
import { createRouter } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { createCirqueQueryClient } from "./lib/query-persistence";
import { routeTree } from "./routeTree.gen";

let preloadListenerRegistered = false;

export function getRouter() {
  if (typeof window !== "undefined" && !preloadListenerRegistered) {
    preloadListenerRegistered = true;
    window.addEventListener("vite:preloadError", (event) => {
      event.preventDefault();
      tryChunkReload();
    });
  }

  const queryClient = createCirqueQueryClient();

  const router = createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: "intent",
    scrollRestoration: true,
    defaultNotFoundComponent: DefaultNotFoundComponent,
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
