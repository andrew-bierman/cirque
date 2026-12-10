import {
  Navigate,
  Outlet,
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import App from "./App";
import { type CirqueSearchParams, validateCirqueSearch } from "./lib/search-params";

export type { CirqueSearchParams };
export { validateCirqueSearch };

const rootRoute = createRootRoute({
  component: () => <Outlet />,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: validateCirqueSearch,
  component: App,
});

const routeTree = rootRoute.addChildren([indexRoute]);

export function createAppRouter() {
  const history =
    typeof window !== "undefined" ? createBrowserHistory() : undefined;
  return createRouter({
    routeTree,
    history,
    defaultNotFoundComponent: () => <Navigate to="/" replace />,
  });
}

export const router = createAppRouter();

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
