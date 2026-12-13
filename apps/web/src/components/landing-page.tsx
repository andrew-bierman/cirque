import {
  AlpineParallaxScene,
  TopographicSectionDivider,
  useAlpineParallax,
} from "@/components/alpine-parallax-scene";
import { EditorialChrome } from "@/components/editorial-chrome";
import {
  LandingAscentStage,
  LandingHeroSection,
  LandingOpenSourceCtaSection,
  LandingStormLeadersSection,
} from "@/components/landing-sections";
import { fetchCompare } from "@/lib/api";
import { unitAtom } from "@/lib/store";
import { useElevationAscent } from "@/lib/use-elevation-ascent";
import { useIsHydrated } from "@/lib/use-hydrated";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo, useRef } from "react";

/** Apple-style sticky scroll-driven Elevation Ascent landing page. */
export function LandingPage() {
  const storedUnit = useAtomValue(unitAtom);
  const isHydrated = useIsHydrated();
  const unit = isHydrated ? storedUnit : "imperial";
  const parallaxRootRef = useRef<HTMLDivElement | null>(null);

  useAlpineParallax(parallaxRootRef);
  const ascent = useElevationAscent();

  const compareQuery = useQuery({
    queryKey: ["compare"],
    queryFn: ({ signal }) => fetchCompare({ signal }),
    staleTime: 1000 * 60 * 10,
  });

  const stormLeaders = useMemo(() => {
    const items = compareQuery.data?.data ?? [];
    return [...items]
      .sort((a, b) => b.snow48h.p50Cm - a.snow48h.p50Cm || b.powderScore - a.powderScore)
      .slice(0, 3);
  }, [compareQuery.data]);

  return (
    <EditorialChrome>
      <div ref={parallaxRootRef} className="alpine-parallax-root relative overflow-x-clip">
        <AlpineParallaxScene />

        <main className="relative z-10 mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
          <LandingHeroSection />

          <LandingAscentStage
            stageSectionRef={ascent.stageSectionRef}
            activeStageKey={ascent.activeStageKey}
            currentElevationFt={ascent.currentElevationFt}
            onSelectStage={ascent.handleSelectStage}
            summitParallaxY={ascent.summitParallaxY}
            midParallaxY={ascent.midParallaxY}
            baseParallaxY={ascent.baseParallaxY}
            contourDashOffset={ascent.contourDashOffset}
            beaconY={ascent.beaconY}
            railScale={ascent.railScale}
          />

          <TopographicSectionDivider variant="ridge" />

          <LandingStormLeadersSection
            isPending={compareQuery.isPending}
            stormLeaders={stormLeaders}
            unit={unit}
          />

          <TopographicSectionDivider variant="contour" />

          <LandingOpenSourceCtaSection />
        </main>
      </div>
    </EditorialChrome>
  );
}

export default LandingPage;
