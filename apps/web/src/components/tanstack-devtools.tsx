import { useIsHydrated } from "@/lib/use-hydrated";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { TanStackRouterDevtools } from "@tanstack/react-router-devtools";

export default function TanStackDevtools() {
  const mounted = useIsHydrated();

  if (!mounted) {
    return null;
  }

  return (
    <>
      <TanStackRouterDevtools position="bottom-left" containerElement="div" />
      <ReactQueryDevtools buttonPosition="bottom-right" />
    </>
  );
}
