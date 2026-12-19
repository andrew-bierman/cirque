import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AlertCircle, RefreshCw } from "lucide-react";

export function QueryErrorCard({
  error,
  fallbackMessage,
  onRetry,
}: {
  error: unknown;
  fallbackMessage: string;
  onRetry: () => void;
}) {
  return (
    <Card className="border-rose/30">
      <CardContent className="flex items-center justify-between gap-4 pt-6">
        <div className="flex items-center gap-3">
          <AlertCircle className="h-5 w-5 text-rose" aria-hidden="true" />
          <p className="text-sm text-ink">
            {error instanceof Error ? error.message : fallbackMessage}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      </CardContent>
    </Card>
  );
}

export function StaleDataRetryBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="status"
      data-testid="stale-cache-retry-banner"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber/35 bg-amber/10 px-4 py-2.5 text-xs text-ink"
    >
      <div className="flex items-center gap-2">
        <AlertCircle className="h-4 w-4 shrink-0 text-amber" aria-hidden="true" />
        <span>{message}</span>
      </div>
      <Button variant="outline" size="sm" onClick={onRetry}>
        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        Retry
      </Button>
    </div>
  );
}
