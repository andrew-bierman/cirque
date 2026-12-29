import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { persistQueryClient } from "@tanstack/react-query-persist-client";
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRouteWithContext,
} from "@tanstack/react-router";
import { type ReactNode, Suspense, lazy, useEffect } from "react";
import appCss from "../index.css?url";
import {
  QUERY_CACHE_BUSTER,
  QUERY_CACHE_MAX_AGE_MS,
  createQueryPersister,
} from "../lib/query-persistence";
import { registerServiceWorker } from "../lib/service-worker";
import { KeyboardShortcuts } from "../components/keyboard-shortcuts";
import { DefaultRouterErrorComponent } from "../components/router-error-boundary";

const LazyTanStackDevtools = import.meta.env.DEV
  ? lazy(() => import("../components/tanstack-devtools"))
  : null;

const THEME_INIT_SCRIPT = `(function(){try{var raw=localStorage.getItem("cirque.user-state");var theme=null;if(raw){var parsed=JSON.parse(raw);if(parsed&&parsed.preferences&&(parsed.preferences.theme==="dark"||parsed.preferences.theme==="light")){theme=parsed.preferences.theme;}}if(!theme){var legacy=localStorage.getItem("cirque.theme");if(legacy==="dark"||legacy==="light"){theme=legacy;}}if(!theme&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches){theme="dark";}if(!theme){theme="light";}var root=document.documentElement;root.classList.remove("dark","light");root.classList.add(theme);root.dataset.theme=theme;}catch(e){}})();`;
const CHUNK_PRELOAD_SCRIPT = `(function(){if(typeof window==="undefined")return;window.addEventListener("vite:preloadError",function(e){e.preventDefault();try{var k="cirque:chunk-reload";var prev=window.sessionStorage.getItem(k);if(prev&&Date.now()-Number(prev)<15000)return;window.sessionStorage.setItem(k,String(Date.now()));}catch(err){}window.location.reload();});})();`;

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
}>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1.0" },
      { name: "theme-color", content: "#0B1E3D" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "Cirque" },
      { title: "Cirque — Open Mountain Weather" },
      {
        name: "description",
        content:
          "Elevation-calibrated mountain snow forecasts across Base, Mid, and Summit bands. Free, open-source, and verified against SNOTEL.",
      },
      { property: "og:site_name", content: "Cirque" },
      { property: "og:type", content: "website" },
      { property: "og:title", content: "Cirque — Open Mountain Weather" },
      {
        property: "og:description",
        content:
          "Elevation-calibrated mountain snow forecasts across Base, Mid, and Summit bands. Free, open-source, and verified against SNOTEL.",
      },
      { property: "og:image", content: "https://cirque.ski/og-image.png" },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: "https://cirque.ski/og-image.png" },
    ],
    links: [
      { rel: "icon", type: "image/png", href: "/favicon.png" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
      { rel: "stylesheet", href: appCss },
      { rel: "alternate", type: "text/markdown", href: "/index.md" },
      { rel: "alternate", type: "application/json", href: "/index.json" },
    ],
    scripts: [{ children: THEME_INIT_SCRIPT }, { children: CHUNK_PRELOAD_SCRIPT }],
  }),
  component: RootComponent,
  errorComponent: DefaultRouterErrorComponent,
});

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  useEffect(() => {
    void registerServiceWorker();

    let unsubscribe: (() => void) | undefined;
    let rafId: number | undefined;
    let timerId: number | undefined;

    const startPersistence = () => {
      const persister = createQueryPersister();
      const [unsub] = persistQueryClient({
        queryClient,
        persister,
        maxAge: QUERY_CACHE_MAX_AGE_MS,
        buster: QUERY_CACHE_BUSTER,
      });
      unsubscribe = unsub;
    };

    if (typeof window.requestAnimationFrame === "function") {
      rafId = window.requestAnimationFrame(() => {
        timerId = window.setTimeout(startPersistence, 0);
      });
    } else {
      timerId = window.setTimeout(startPersistence, 0);
    }

    return () => {
      if (rafId !== undefined) {
        window.cancelAnimationFrame(rafId);
      }
      if (timerId !== undefined) {
        window.clearTimeout(timerId);
      }
      unsubscribe?.();
    };
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <RootDocument>
        <Outlet />
        <KeyboardShortcuts />
        {LazyTanStackDevtools && (
          <Suspense fallback={null}>
            <LazyTanStackDevtools />
          </Suspense>
        )}
      </RootDocument>
    </QueryClientProvider>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body className="bg-canvas text-ink antialiased selection:bg-glacier/20 selection:text-ink">
        {children}
        <Scripts />
      </body>
    </html>
  );
}
