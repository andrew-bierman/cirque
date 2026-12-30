import { type RefObject, memo, useEffect } from "react";

interface SnowCrystalSpec {
  id: string;
  leftPct: number;
  topPct: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  opacity: number;
  plane: "far" | "near";
}

const SNOW_CRYSTALS: ReadonlyArray<SnowCrystalSpec> = [
  { id: "c1", leftPct: 7, topPct: 12, sizePx: 5, durationSec: 18, delaySec: -2, opacity: 0.45, plane: "far" },
  { id: "c2", leftPct: 16, topPct: 28, sizePx: 7, durationSec: 14, delaySec: -7, opacity: 0.6, plane: "near" },
  { id: "c3", leftPct: 24, topPct: 8, sizePx: 4, durationSec: 21, delaySec: -11, opacity: 0.38, plane: "far" },
  { id: "c4", leftPct: 33, topPct: 42, sizePx: 6, durationSec: 16, delaySec: -4, opacity: 0.5, plane: "near" },
  { id: "c5", leftPct: 41, topPct: 18, sizePx: 5, durationSec: 19, delaySec: -9, opacity: 0.42, plane: "far" },
  { id: "c6", leftPct: 49, topPct: 34, sizePx: 8, durationSec: 13, delaySec: -6, opacity: 0.62, plane: "near" },
  { id: "c7", leftPct: 58, topPct: 14, sizePx: 4, durationSec: 22, delaySec: -14, opacity: 0.35, plane: "far" },
  { id: "c8", leftPct: 65, topPct: 48, sizePx: 6, durationSec: 15, delaySec: -3, opacity: 0.54, plane: "near" },
  { id: "c9", leftPct: 74, topPct: 22, sizePx: 5, durationSec: 20, delaySec: -12, opacity: 0.44, plane: "far" },
  { id: "c10", leftPct: 82, topPct: 38, sizePx: 7, durationSec: 14, delaySec: -8, opacity: 0.58, plane: "near" },
  { id: "c11", leftPct: 90, topPct: 15, sizePx: 4, durationSec: 23, delaySec: -5, opacity: 0.36, plane: "far" },
  { id: "c12", leftPct: 94, topPct: 52, sizePx: 6, durationSec: 17, delaySec: -10, opacity: 0.48, plane: "near" },
  { id: "c13", leftPct: 12, topPct: 58, sizePx: 5, durationSec: 19, delaySec: -15, opacity: 0.4, plane: "far" },
  { id: "c14", leftPct: 29, topPct: 64, sizePx: 7, durationSec: 15, delaySec: -1, opacity: 0.52, plane: "near" },
  { id: "c15", leftPct: 53, topPct: 60, sizePx: 4, durationSec: 21, delaySec: -13, opacity: 0.38, plane: "far" },
  { id: "c16", leftPct: 77, topPct: 66, sizePx: 6, durationSec: 16, delaySec: -6, opacity: 0.5, plane: "near" },
];

function setCssVarIfChanged(
  root: HTMLElement,
  name: string,
  value: string,
  lastValues: Record<string, string>,
): void {
  if (lastValues[name] !== value) {
    lastValues[name] = value;
    root.style.setProperty(name, value);
  }
}

/**
 * Drives `--p-scroll`, `--p-mx`, and `--p-my` on `rootRef` via a single
 * `requestAnimationFrame`-throttled scroll + pointer listener with zero React
 * re-renders. Caches viewport & scroll bounds to avoid forced synchronous layout
 * reads on `pointermove`, and honors `prefers-reduced-motion: reduce`.
 */
export function useAlpineParallax(rootRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const coarsePointerQuery = window.matchMedia("(pointer: coarse)");

    let rafId: number | null = null;
    let pointerX = 0;
    let pointerY = 0;
    let viewportW = Math.max(1, window.innerWidth);
    let viewportH = Math.max(1, window.innerHeight);
    let maxScroll = Math.max(1, document.documentElement.scrollHeight - viewportH);
    let scrollDirty = true;
    let pointerDirty = true;
    const lastValues: Record<string, string> = {};

    const measureLayout = () => {
      viewportW = Math.max(1, window.innerWidth);
      viewportH = Math.max(1, window.innerHeight);
      maxScroll = Math.max(1, document.documentElement.scrollHeight - viewportH);
      scrollDirty = true;
    };

    const resetVars = () => {
      setCssVarIfChanged(root, "--p-scroll", "0", lastValues);
      setCssVarIfChanged(root, "--p-mx", "0", lastValues);
      setCssVarIfChanged(root, "--p-my", "0", lastValues);
      scrollDirty = false;
      pointerDirty = false;
    };

    const flush = () => {
      rafId = null;
      if (motionQuery.matches) {
        resetVars();
        return;
      }

      if (scrollDirty) {
        scrollDirty = false;
        const scrollProgress = Math.min(1, Math.max(0, window.scrollY / maxScroll));
        setCssVarIfChanged(root, "--p-scroll", scrollProgress.toFixed(4), lastValues);
      }

      if (pointerDirty) {
        pointerDirty = false;
        if (coarsePointerQuery.matches) {
          setCssVarIfChanged(root, "--p-mx", "0", lastValues);
          setCssVarIfChanged(root, "--p-my", "0", lastValues);
        } else {
          setCssVarIfChanged(root, "--p-mx", pointerX.toFixed(4), lastValues);
          setCssVarIfChanged(root, "--p-my", pointerY.toFixed(4), lastValues);
        }
      }
    };

    const schedule = () => {
      if (motionQuery.matches || rafId !== null) return;
      rafId = window.requestAnimationFrame(flush);
    };

    const handleScroll = () => {
      scrollDirty = true;
      schedule();
    };

    const handleResize = () => {
      measureLayout();
      pointerDirty = true;
      schedule();
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (motionQuery.matches || coarsePointerQuery.matches) return;
      pointerX = (event.clientX / viewportW) * 2 - 1;
      pointerY = (event.clientY / viewportH) * 2 - 1;
      pointerDirty = true;
      schedule();
    };

    const handlePointerLeave = () => {
      pointerX = 0;
      pointerY = 0;
      pointerDirty = true;
      schedule();
    };

    const handleMotionChange = () => {
      if (motionQuery.matches) {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        resetVars();
      } else {
        measureLayout();
        pointerDirty = true;
        schedule();
      }
    };

    const handleCoarseChange = () => {
      pointerDirty = true;
      schedule();
    };

    if (motionQuery.matches) {
      resetVars();
    } else {
      flush();
    }

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            measureLayout();
            schedule();
          })
        : null;
    resizeObserver?.observe(document.documentElement);

    window.addEventListener("scroll", handleScroll, { passive: true });
    window.addEventListener("resize", handleResize, { passive: true });
    window.addEventListener("pointermove", handlePointerMove, {
      passive: true,
    });
    document.documentElement.addEventListener(
      "mouseleave",
      handlePointerLeave,
      { passive: true },
    );
    motionQuery.addEventListener("change", handleMotionChange);
    coarsePointerQuery.addEventListener("change", handleCoarseChange);

    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener("scroll", handleScroll);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("pointermove", handlePointerMove);
      document.documentElement.removeEventListener(
        "mouseleave",
        handlePointerLeave,
      );
      motionQuery.removeEventListener("change", handleMotionChange);
      coarsePointerQuery.removeEventListener("change", handleCoarseChange);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [rootRef]);
}

/**
 * Multi-layer GPU-composited alpine topographic parallax backdrop.
 * Consumes `--p-scroll`, `--p-mx`, and `--p-my` set on an ancestor container.
 */
export const AlpineParallaxScene = memo(function AlpineParallaxScene() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden select-none"
    >
      {/* Layer 0: Atmospheric Alpine Sky */}
      <div className="alpine-scene-sky absolute inset-0" />

      {/* Layer 1: 500mb / 700mb Isobar Curves & Topographic Contour Rings (0.04x) */}
      <div
        className="alpine-parallax-layer alpine-layer-sky-carto absolute inset-0"
      >
        <svg
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMidYMid slice"
          className="h-full w-full"
        >
          <defs>
            <radialGradient id="alpine-sun-halo" cx="72%" cy="14%" r="48%">
              <stop
                offset="0%"
                stopColor="var(--cirque-alpine-halo)"
                stopOpacity="0.45"
              />
              <stop
                offset="55%"
                stopColor="var(--cirque-glacier)"
                stopOpacity="0.08"
              />
              <stop offset="100%" stopColor="transparent" stopOpacity="0" />
            </radialGradient>
          </defs>

          <rect x="0" y="0" width="1440" height="900" fill="url(#alpine-sun-halo)" />

          {/* Sweeping 500mb & 700mb Isobar Curves */}
          <g fill="none" stroke="var(--cirque-alpine-contour)">
            <path
              d="M -80 186 C 240 92, 540 248, 880 132 C 1120 50, 1320 116, 1520 74"
              strokeWidth="1.25"
              strokeOpacity="0.46"
              strokeDasharray="8 6"
            />
            <path
              d="M -60 258 C 280 162, 580 318, 920 202 C 1150 124, 1340 186, 1520 148"
              strokeWidth="1"
              strokeOpacity="0.34"
            />
            <path
              d="M -40 342 C 300 244, 620 384, 980 278 C 1190 216, 1360 264, 1520 232"
              strokeWidth="0.9"
              strokeOpacity="0.24"
              strokeDasharray="3 5"
            />
          </g>

          {/* Isobar Cartographic Labels */}
          <g
            fill="var(--cirque-alpine-label)"
            fontFamily="var(--font-mono)"
            fontSize="10"
            letterSpacing="0.08em"
          >
            <text x="114" y="138" opacity="0.72">
              500 mb · 5,580 m
            </text>
            <text x="1040" y="158" opacity="0.62">
              700 mb · 3,010 m
            </text>
          </g>

          {/* Topographic Elevation Contour Rings */}
          <g fill="none" stroke="var(--cirque-alpine-contour)" opacity="0.32">
            <ellipse cx="1080" cy="310" rx="210" ry="74" transform="rotate(-11 1080 310)" strokeWidth="1" />
            <ellipse cx="1080" cy="310" rx="162" ry="54" transform="rotate(-11 1080 310)" strokeWidth="0.95" />
            <ellipse cx="1080" cy="310" rx="116" ry="37" transform="rotate(-11 1080 310)" strokeWidth="0.9" />
            <ellipse cx="1080" cy="310" rx="68" ry="20" transform="rotate(-11 1080 310)" strokeWidth="0.85" strokeDasharray="4 4" />

            <ellipse cx="290" cy="380" rx="170" ry="52" transform="rotate(8 290 380)" strokeWidth="0.9" />
            <ellipse cx="290" cy="380" rx="118" ry="34" transform="rotate(8 290 380)" strokeWidth="0.85" />
            <ellipse cx="290" cy="380" rx="66" ry="18" transform="rotate(8 290 380)" strokeWidth="0.8" />
          </g>
        </svg>
      </div>

      {/* Layer 2: Elevation-Band Cutlines + -15°C DGZ Band (0.14x) */}
      <div className="alpine-parallax-layer alpine-layer-cutlines absolute inset-0">
        <svg
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMidYMid slice"
          className="h-full w-full"
        >
          <defs>
            <linearGradient id="alpine-dgz-band" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--cirque-glacier)" stopOpacity="0" />
              <stop offset="50%" stopColor="var(--cirque-glacier)" stopOpacity="0.11" />
              <stop offset="100%" stopColor="var(--cirque-glacier)" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* -15°C Dendritic Growth Zone Band */}
          <rect x="0" y="348" width="1440" height="68" fill="url(#alpine-dgz-band)" />

          <g
            stroke="var(--cirque-alpine-cutline)"
            strokeWidth="1"
            strokeDasharray="4 8"
          >
            <line x1="0" y1="286" x2="1440" y2="286" />
            <line x1="0" y1="382" x2="1440" y2="382" strokeDasharray="2 6" />
            <line x1="0" y1="494" x2="1440" y2="494" />
            <line x1="0" y1="636" x2="1440" y2="636" />
          </g>

          <g
            fill="var(--cirque-alpine-label)"
            fontFamily="var(--font-mono)"
            fontSize="10"
            letterSpacing="0.08em"
          >
            <text x="32" y="278" opacity="0.72">
              SUMMIT 11,000FT
            </text>
            <text x="1282" y="374" opacity="0.82">
              -15°C DGZ
            </text>
            <text x="32" y="486" opacity="0.64">
              MID 9,600FT
            </text>
            <text x="32" y="628" opacity="0.58">
              BASE 8,500FT
            </text>
          </g>
        </svg>
      </div>

      {/* Layer 3a: Tier 1 — Far Granite Spires (0.08x) */}
      <div className="alpine-parallax-layer alpine-layer-spires absolute inset-x-0 bottom-[-14%] h-[88%]">
        <svg
          viewBox="0 0 1440 760"
          preserveAspectRatio="xMidYMax slice"
          className="h-full w-full"
        >
          <path
            d="M -40 760 L -40 468 L 96 364 L 194 402 L 318 242 L 424 328 L 548 188 L 656 286 L 784 146 L 892 252 L 1018 196 L 1148 298 L 1284 214 L 1480 372 L 1480 760 Z"
            fill="var(--cirque-ridge-far)"
          />
          {/* Sunlit / Moonlit Relief Facets */}
          <path
            d="M 318 242 L 424 328 L 368 424 L 274 374 Z M 548 188 L 656 286 L 606 392 L 502 332 Z M 784 146 L 892 252 L 836 376 L 732 304 Z M 1284 214 L 1480 372 L 1364 446 L 1228 342 Z"
            fill="var(--cirque-ridge-far-facet)"
          />
          <path
            d="M -40 468 L 96 364 L 194 402 L 318 242 L 424 328 L 548 188 L 656 286 L 784 146 L 892 252 L 1018 196 L 1148 298 L 1284 214 L 1480 372"
            fill="none"
            stroke="var(--cirque-ridge-far-stroke)"
            strokeWidth="1.2"
          />
        </svg>
      </div>

      {/* Layer 3b: Tier 2 — Mid Couloir Ridge (0.20x) */}
      <div className="alpine-parallax-layer alpine-layer-couloir absolute inset-x-0 bottom-[-18%] h-[80%]">
        <svg
          viewBox="0 0 1440 700"
          preserveAspectRatio="xMidYMax slice"
          className="h-full w-full"
        >
          <path
            d="M -40 700 L -40 444 L 128 352 L 266 408 L 412 276 L 528 348 L 682 268 L 814 358 L 968 238 L 1106 334 L 1244 278 L 1480 410 L 1480 700 Z"
            fill="var(--cirque-ridge-mid)"
          />
          <path
            d="M 412 276 L 528 348 L 468 456 L 368 408 Z M 968 238 L 1106 334 L 1044 448 L 918 378 Z"
            fill="var(--cirque-ridge-mid-facet)"
          />
          <path
            d="M -40 444 L 128 352 L 266 408 L 412 276 L 528 348 L 682 268 L 814 358 L 968 238 L 1106 334 L 1244 278 L 1480 410"
            fill="none"
            stroke="var(--cirque-ridge-mid-stroke)"
            strokeWidth="1.35"
          />
        </svg>
      </div>

      {/* Layer 3c: Tier 3 — Snow-Loaded Bowl (0.38x) */}
      <div className="alpine-parallax-layer alpine-layer-bowl absolute inset-x-0 bottom-[-22%] h-[72%]">
        <svg
          viewBox="0 0 1440 620"
          preserveAspectRatio="xMidYMax slice"
          className="h-full w-full"
        >
          <path
            d="M -40 620 L -40 378 Q 180 318 360 392 Q 560 472 740 344 Q 940 246 1130 356 Q 1300 412 1480 332 L 1480 620 Z"
            fill="var(--cirque-ridge-bowl)"
          />
          {/* Etched Topographic Striations */}
          <g fill="none" stroke="var(--cirque-alpine-contour)" opacity="0.34">
            <path d="M 40 426 Q 280 396 490 456 T 980 414 T 1410 420" strokeWidth="1" />
            <path d="M 110 474 Q 360 446 610 492 T 1120 458 T 1420 468" strokeWidth="0.9" strokeDasharray="5 5" />
          </g>
          <path
            d="M -40 378 Q 180 318 360 392 Q 560 472 740 344 Q 940 246 1130 356 Q 1300 412 1480 332"
            fill="none"
            stroke="var(--cirque-ridge-bowl-stroke)"
            strokeWidth="1.5"
          />
        </svg>
      </div>

      {/* Layer 3d: Tier 4 — Foreground Timberline Crest (0.60x) */}
      <div className="alpine-parallax-layer alpine-layer-timberline absolute inset-x-0 bottom-[-26%] h-[62%]">
        <svg
          viewBox="0 0 1440 540"
          preserveAspectRatio="xMidYMax slice"
          className="h-full w-full"
        >
          <path
            d="M -40 540 L -40 338 L 94 318 L 184 352 L 308 326 L 444 374 L 588 334 L 728 386 L 876 344 L 1014 392 L 1168 338 L 1304 368 L 1480 326 L 1480 540 Z"
            fill="var(--cirque-ridge-fore)"
          />
          <path
            d="M -40 338 L 94 318 L 184 352 L 308 326 L 444 374 L 588 334 L 728 386 L 876 344 L 1014 392 L 1168 338 L 1304 368 L 1480 326"
            fill="none"
            stroke="var(--cirque-ridge-fore-stroke)"
            strokeWidth="1.4"
          />
        </svg>
      </div>

      {/* Layer 4: Drifting Crystalline Snowfield Accents (Pure CSS/SVG) */}
      <div className="absolute inset-0 overflow-hidden">
        {SNOW_CRYSTALS.map((flake) => (
          <span
            key={flake.id}
            className={
              flake.plane === "near"
                ? "alpine-snow-flake alpine-snow-flake-near"
                : "alpine-snow-flake alpine-snow-flake-far"
            }
            style={{
              left: `${flake.leftPct}%`,
              top: `${flake.topPct}%`,
              width: `${flake.sizePx}px`,
              height: `${flake.sizePx}px`,
              opacity: flake.opacity,
              animationDuration: `${flake.durationSec}s`,
              animationDelay: `${flake.delaySec}s`,
            }}
          >
            <svg viewBox="0 0 12 12" className="h-full w-full">
              <path
                d="M6 0.8 L7.2 4.8 L11.2 6 L7.2 7.2 L6 11.2 L4.8 7.2 L0.8 6 L4.8 4.8 Z"
                fill="var(--cirque-snow-crystal)"
              />
            </svg>
          </span>
        ))}
      </div>

      {/* Bottom Atmospheric Mist Fade so lower page content stays crisp */}
      <div className="alpine-scene-bottom-fade absolute inset-x-0 bottom-0 h-56" />
    </div>
  );
});

interface TopographicSectionDividerProps {
  variant?: "ridge" | "contour";
  className?: string;
}

/**
 * Sculptural topographic/diagonal divider between landing page bands.
 */
export const TopographicSectionDivider = memo(function TopographicSectionDivider({
  variant = "ridge",
  className = "",
}: TopographicSectionDividerProps) {
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none relative my-4 w-full overflow-hidden sm:my-6 ${className}`}
    >
      <svg
        viewBox="0 0 1200 56"
        preserveAspectRatio="none"
        className="h-9 w-full sm:h-12"
      >
        {variant === "ridge" ? (
          <>
            <path
              d="M 0 42 L 220 26 L 410 34 L 640 14 L 880 32 L 1060 20 L 1200 30"
              fill="none"
              stroke="var(--cirque-border-strong)"
              strokeWidth="1.2"
            />
            <path
              d="M 0 48 L 280 34 L 540 42 L 790 24 L 1020 38 L 1200 34"
              fill="none"
              stroke="var(--cirque-alpine-contour)"
              strokeWidth="1"
              strokeDasharray="4 6"
              opacity="0.65"
            />
          </>
        ) : (
          <>
            <path
              d="M 0 38 Q 260 12 560 32 T 1200 22"
              fill="none"
              stroke="var(--cirque-border-strong)"
              strokeWidth="1.2"
            />
            <path
              d="M 0 46 Q 320 24 640 40 T 1200 32"
              fill="none"
              stroke="var(--cirque-alpine-contour)"
              strokeWidth="1"
              strokeDasharray="5 5"
              opacity="0.6"
            />
          </>
        )}
      </svg>
    </div>
  );
});
