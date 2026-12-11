import { addProtocol, type RequestParameters } from "maplibre-gl";

export const TERRARIUM_TILE_URL =
  "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
export const WINTER_BASE_TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}";
export const SATELLITE_TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
export const TOPO_TILE_URL = "https://a.tile.opentopomap.org/{z}/{x}/{y}.png";
export const OPENSKIMAP_TILE_URL = "https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png";

const EARTH_CIRCUMFERENCE_M = 40_075_016.685_578_49;
const EARTH_RADIUS_M = 6_371_008.8;
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const DEFAULT_ASPECT_METERS_PER_PIXEL = 30;
const SNOWLINE_BAND_HALF_WIDTH_M = 45;

export interface MapLibreProtocolRegistrar {
  addProtocol: typeof addProtocol;
}

export const SLOPE_ANGLE_LEGEND = [
  { label: "30°–34°", color: "rgba(250, 204, 21, 0.85)" },
  { label: "35°–39°", color: "rgba(249, 115, 22, 0.88)" },
  { label: "40°–45°", color: "rgba(239, 68, 68, 0.90)" },
  { label: ">45°", color: "rgba(168, 85, 247, 0.88)" },
] as const;

export const ASPECT_LEGEND = [
  { label: "North / Powder", color: "#0284c7" },
  { label: "East / West", color: "#64748b" },
  { label: "South / Sun-baked", color: "#f59e0b" },
] as const;

export function decodeTerrariumElevationM(r: number, g: number, b: number): number {
  return r * 256 + g + b / 256 - 32768;
}

export function getSlopeColorRgba(slopeDeg: number): readonly [number, number, number, number] {
  if (slopeDeg < 30) {
    return [0, 0, 0, 0];
  }
  if (slopeDeg < 35) {
    return [250, 204, 21, Math.round(0.42 * 255)];
  }
  if (slopeDeg < 40) {
    return [249, 115, 22, Math.round(0.52 * 255)];
  }
  if (slopeDeg <= 45) {
    return [239, 68, 68, Math.round(0.6 * 255)];
  }
  return [168, 85, 247, Math.round(0.58 * 255)];
}

function decodeTerrariumElevations(demRgba: Uint8ClampedArray, pixelCount: number): Float32Array {
  const elev = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    const base = i * 4;
    elev[i] = decodeTerrariumElevationM(
      demRgba[base] ?? 0,
      demRgba[base + 1] ?? 0,
      demRgba[base + 2] ?? 0,
    );
  }
  return elev;
}

function computeTileRowMetersPerPixel(
  tileZ: number,
  tileY: number,
  py: number,
  width: number,
  height: number,
): number {
  const numTiles = 2 ** tileZ;
  const n = Math.PI - (2 * Math.PI * (tileY + (py + 0.5) / height)) / numTiles;
  const latRad = Math.atan(Math.sinh(n));
  return Math.max(0.25, (EARTH_CIRCUMFERENCE_M * Math.cos(latRad)) / (width * numTiles));
}

function writeRgbaPixel(
  out: Uint8ClampedArray,
  pixelIndex: number,
  rgba: readonly [number, number, number, number],
): void {
  const [r, g, b, a] = rgba;
  if (a <= 0) {
    return;
  }
  const outIdx = pixelIndex * 4;
  out[outIdx] = r;
  out[outIdx + 1] = g;
  out[outIdx + 2] = b;
  out[outIdx + 3] = a;
}

export function computeSlopeAngleTileRgba(
  demRgba: Uint8ClampedArray,
  width: number,
  height: number,
  tileZ: number,
  tileY: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  if (width < 2 || height < 2) {
    return out;
  }

  const elev = decodeTerrariumElevations(demRgba, width * height);

  for (let py = 0; py < height; py += 1) {
    const metersPerPixel = computeTileRowMetersPerPixel(tileZ, tileY, py, width, height);
    const yPrev = py > 0 ? py - 1 : 0;
    const yNext = py < height - 1 ? py + 1 : height - 1;
    const dyMeters = (yNext - yPrev) * metersPerPixel;

    for (let px = 0; px < width; px += 1) {
      const xPrev = px > 0 ? px - 1 : 0;
      const xNext = px < width - 1 ? px + 1 : width - 1;
      const dxMeters = (xNext - xPrev) * metersPerPixel;

      const dzdx = (elev[py * width + xNext] - elev[py * width + xPrev]) / dxMeters;
      const dzdy = (elev[yNext * width + px] - elev[yPrev * width + px]) / dyMeters;
      const slopeDeg = Math.atan(Math.hypot(dzdx, dzdy)) * RAD_TO_DEG;

      writeRgbaPixel(out, py * width + px, getSlopeColorRgba(slopeDeg));
    }
  }

  return out;
}

/**
 * Classifies slope aspect into powder-retention (North) vs solar-exposure (South) shading.
 * `aspectCos` is `cos(aspectRad)` where `aspectRad = atan2(-dzdx, dzdy)` (0° = North).
 */
export function getAspectColorRgba(
  slopeDeg: number,
  aspectCos: number,
): readonly [number, number, number, number] {
  if (slopeDeg < 8) {
    return [0, 0, 0, 0];
  }
  if (aspectCos >= 0.707) {
    return [2, 132, 199, 135];
  }
  if (aspectCos >= 0.382) {
    return [56, 189, 248, 95];
  }
  if (aspectCos <= -0.707) {
    return [245, 158, 11, 135];
  }
  if (aspectCos <= -0.382) {
    return [251, 191, 36, 95];
  }
  return [100, 116, 139, 55];
}

/**
 * Computes slope aspect RGBA shading from a Terrarium DEM tile.
 * Flat terrain (< 8°) remains transparent; North-facing slopes render glacial blue and
 * South-facing slopes render warm solar amber.
 */
export function computeAspectTileRgba(
  terrariumRgba: Uint8ClampedArray,
  width: number,
  height: number,
  tileZ?: number,
  tileY?: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  if (width < 2 || height < 2) {
    return out;
  }

  const elev = decodeTerrariumElevations(terrariumRgba, width * height);
  const useMercatorScale = tileZ !== undefined && tileY !== undefined;

  for (let py = 0; py < height; py += 1) {
    const metersPerPixel = useMercatorScale
      ? computeTileRowMetersPerPixel(tileZ, tileY, py, width, height)
      : DEFAULT_ASPECT_METERS_PER_PIXEL;
    const yPrev = py > 0 ? py - 1 : 0;
    const yNext = py < height - 1 ? py + 1 : height - 1;
    const dyMeters = (yNext - yPrev) * metersPerPixel;

    for (let px = 0; px < width; px += 1) {
      const xPrev = px > 0 ? px - 1 : 0;
      const xNext = px < width - 1 ? px + 1 : width - 1;
      const dxMeters = (xNext - xPrev) * metersPerPixel;

      const dzdx = (elev[py * width + xNext] - elev[py * width + xPrev]) / dxMeters;
      const dzdy = (elev[yNext * width + px] - elev[yPrev * width + px]) / dyMeters;
      const gradMag = Math.hypot(dzdx, dzdy);
      if (gradMag === 0) {
        continue;
      }

      const slopeDeg = Math.atan(gradMag) * RAD_TO_DEG;
      // In image coordinates +y points south, so cos(atan2(-dzdx, dzdy)) simplifies to dzdy / gradMag.
      const aspectCos = dzdy / gradMag;
      writeRgbaPixel(out, py * width + px, getAspectColorRgba(slopeDeg, aspectCos));
    }
  }

  return out;
}

/**
 * Computes live snow-line contour & alpine snowpack glaze from a Terrarium DEM tile.
 */
export function computeSnowlineTileRgba(
  terrariumRgba: Uint8ClampedArray,
  width: number,
  height: number,
  snowLineM: number,
): Uint8ClampedArray {
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(pixelCount * 4);
  if (width < 1 || height < 1) {
    return out;
  }

  const lowerBandM = snowLineM - SNOWLINE_BAND_HALF_WIDTH_M;
  const upperBandM = snowLineM + SNOWLINE_BAND_HALF_WIDTH_M;

  for (let i = 0; i < pixelCount; i += 1) {
    const base = i * 4;
    const elevM = decodeTerrariumElevationM(
      terrariumRgba[base] ?? 0,
      terrariumRgba[base + 1] ?? 0,
      terrariumRgba[base + 2] ?? 0,
    );

    if (elevM < lowerBandM) {
      continue;
    }
    if (elevM <= upperBandM) {
      writeRgbaPixel(out, i, [14, 165, 233, 190]);
    } else {
      writeRgbaPixel(out, i, [224, 242, 254, 115]);
    }
  }

  return out;
}

type RenderCanvas = OffscreenCanvas | HTMLCanvasElement;

function createRenderCanvas(width: number, height: number): RenderCanvas {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function canvasToPngArrayBuffer(canvas: RenderCanvas): Promise<ArrayBuffer> {
  if ("convertToBlob" in canvas) {
    const blob = await canvas.convertToBlob({ type: "image/png" });
    return blob.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("Failed to encode terrain overlay tile PNG"));
        return;
      }
      blob.arrayBuffer().then(resolve, reject);
    }, "image/png");
  });
}

async function decodeTileImage(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap !== "undefined") {
    return createImageBitmap(blob);
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Failed to decode Terrarium tile image"));
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function renderTerrariumOverlayPng(
  blob: Blob,
  computeOverlayRgba: (
    demRgba: Uint8ClampedArray,
    width: number,
    height: number,
  ) => Uint8ClampedArray,
): Promise<ArrayBuffer> {
  const image = await decodeTileImage(blob);
  try {
    const width = image.width || 256;
    const height = image.height || 256;

    if (width < 2 || height < 2) {
      const emptyCanvas = createRenderCanvas(256, 256);
      return canvasToPngArrayBuffer(emptyCanvas);
    }

    const srcCanvas = createRenderCanvas(width, height);
    const srcCtx = srcCanvas.getContext("2d", { willReadFrequently: true }) as
      | OffscreenCanvasRenderingContext2D
      | CanvasRenderingContext2D
      | null;
    if (!srcCtx) {
      throw new Error("2D canvas context unavailable for terrain calculation");
    }

    srcCtx.drawImage(image, 0, 0, width, height);
    const demData = srcCtx.getImageData(0, 0, width, height);
    const overlayRgba = computeOverlayRgba(demData.data, width, height);

    const outCanvas = createRenderCanvas(width, height);
    const outCtx = outCanvas.getContext("2d") as
      | OffscreenCanvasRenderingContext2D
      | CanvasRenderingContext2D
      | null;
    if (!outCtx) {
      throw new Error("2D canvas output context unavailable for terrain overlay tile");
    }

    const outImageData = outCtx.createImageData(width, height);
    outImageData.data.set(overlayRgba);
    outCtx.putImageData(outImageData, 0, 0);

    return canvasToPngArrayBuffer(outCanvas);
  } finally {
    if ("close" in image && typeof image.close === "function") {
      image.close();
    }
  }
}

async function fetchTerrariumTileBlob(
  tileZ: number,
  tileX: number,
  tileY: number,
  signal: AbortSignal,
): Promise<Blob> {
  const terrariumUrl = TERRARIUM_TILE_URL.replace("{z}", String(tileZ))
    .replace("{x}", String(tileX))
    .replace("{y}", String(tileY));

  const response = await fetch(terrariumUrl, { signal });
  if (!response.ok) {
    throw new Error(`Terrarium tile fetch failed (${response.status})`);
  }
  return response.blob();
}

function parseProtocolTileCoords(
  url: string,
  scheme: string,
): { tileZ: number; tileX: number; tileY: number } {
  const match = url.match(new RegExp(`^${scheme}:\\/\\/(\\d+)\\/(\\d+)\\/(\\d+)`));
  if (!match) {
    throw new Error(`Invalid ${scheme} tile URL: ${url}`);
  }
  return {
    tileZ: Number(match[1]),
    tileX: Number(match[2]),
    tileY: Number(match[3]),
  };
}

let slopeProtocolRegistered = false;
let aspectProtocolRegistered = false;
let snowlineProtocolRegistered = false;

export function registerSlopeProtocol(maplibregl?: MapLibreProtocolRegistrar): void {
  if (slopeProtocolRegistered) {
    return;
  }
  slopeProtocolRegistered = true;

  const register = maplibregl?.addProtocol ?? addProtocol;
  register("slope", async (params: RequestParameters, abortController: AbortController) => {
    const { tileZ, tileX, tileY } = parseProtocolTileCoords(params.url, "slope");
    const blob = await fetchTerrariumTileBlob(tileZ, tileX, tileY, abortController.signal);
    const data = await renderTerrariumOverlayPng(blob, (dem, w, h) =>
      computeSlopeAngleTileRgba(dem, w, h, tileZ, tileY),
    );
    return { data };
  });
}

/**
 * Registers the `aspect://{z}/{x}/{y}` MapLibre custom protocol for N/S aspect shading.
 */
export function registerAspectProtocol(maplibregl?: MapLibreProtocolRegistrar): void {
  if (aspectProtocolRegistered) {
    return;
  }
  aspectProtocolRegistered = true;

  const register = maplibregl?.addProtocol ?? addProtocol;
  register("aspect", async (params: RequestParameters, abortController: AbortController) => {
    const { tileZ, tileX, tileY } = parseProtocolTileCoords(params.url, "aspect");
    const blob = await fetchTerrariumTileBlob(tileZ, tileX, tileY, abortController.signal);
    const data = await renderTerrariumOverlayPng(blob, (dem, w, h) =>
      computeAspectTileRgba(dem, w, h, tileZ, tileY),
    );
    return { data };
  });
}

/**
 * Registers the `snowline://{z}/{x}/{y}?elev=<m>` MapLibre custom protocol for live snow-line rendering.
 */
export function registerSnowlineProtocol(maplibregl?: MapLibreProtocolRegistrar): void {
  if (snowlineProtocolRegistered) {
    return;
  }
  snowlineProtocolRegistered = true;

  const register = maplibregl?.addProtocol ?? addProtocol;
  register("snowline", async (params: RequestParameters, abortController: AbortController) => {
    const { tileZ, tileX, tileY } = parseProtocolTileCoords(params.url, "snowline");
    const queryIdx = params.url.indexOf("?");
    const searchParams =
      queryIdx >= 0 ? new URLSearchParams(params.url.slice(queryIdx + 1)) : null;
    const rawElev = searchParams?.get("elev");
    const parsedElev = rawElev !== null && rawElev !== undefined ? Number(rawElev) : Number.NaN;
    const snowLineM = Number.isFinite(parsedElev) ? parsedElev : 2400;

    const blob = await fetchTerrariumTileBlob(tileZ, tileX, tileY, abortController.signal);
    const data = await renderTerrariumOverlayPng(blob, (dem, w, h) =>
      computeSnowlineTileRgba(dem, w, h, snowLineM),
    );
    return { data };
  });
}

export function createGeoCircleRing(
  longitude: number,
  latitude: number,
  radiusMeters: number,
  steps = 28,
): [number, number][] {
  const latRad = latitude * DEG_TO_RAD;
  const lngRad = longitude * DEG_TO_RAD;
  const angularDist = radiusMeters / EARTH_RADIUS_M;
  const sinLat = Math.sin(latRad);
  const cosLat = Math.cos(latRad);
  const sinDist = Math.sin(angularDist);
  const cosDist = Math.cos(angularDist);

  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const bearing = (2 * Math.PI * i) / steps;
    const pLat = Math.asin(sinLat * cosDist + cosLat * sinDist * Math.cos(bearing));
    const pLng =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * sinDist * cosLat,
        cosDist - sinLat * Math.sin(pLat),
      );
    ring.push([pLng * RAD_TO_DEG, pLat * RAD_TO_DEG]);
  }
  return ring;
}

export function supportsWebGL(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ??
      canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false }) ??
      canvas.getContext("experimental-webgl", { failIfMajorPerformanceCaveat: false });
    return Boolean(gl);
  } catch {
    return false;
  }
}
