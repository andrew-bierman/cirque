import { isChunkLoadError, tryChunkReload } from "@/lib/chunk-reload";
import { RefreshCw } from "lucide-react";
import { useEffect } from "react";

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
          className="inline-flex h-9 items-center justify-center gap-2 rounded-full bg-glacier px-4 text-xs font-semibold text-white dark:text-slate-950 shadow-xs transition-opacity duration-150 hover:opacity-92 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-glacier"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Reload page</span>
        </button>
      </div>
    </div>
  );
}
