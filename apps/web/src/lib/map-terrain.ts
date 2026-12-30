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
const MAX_MERCATOR_LAT = 85.051_128_78;
const TERRARIUM_TILE_CACHE_MAX = 48;

// Precomputed squared tangents let the 65K-pixel DEM kernels classify slope & aspect bands
// without Math.hypot, Math.atan, or Math.atan2 per pixel.
const TAN_8_SQ = Math.tan(8 * DEG_TO_RAD) ** 2;
const TAN_30_SQ = Math.tan(30 * DEG_TO_RAD) ** 2;
const TAN_35_SQ = Math.tan(35 * DEG_TO_RAD) ** 2;
const TAN_40_SQ = Math.tan(40 * DEG_TO_RAD) ** 2;
const TAN_45_SQ = 1;

const PROTOCOL_COORDS_RE = /^([a-z]+):\/\/(\d+)\/(\d+)\/(\d+)/;

const COMPASS_LABELS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;

export type CompassAspectLabel = (typeof COMPASS_LABELS)[number];

export interface AvalancheSlopeBand {
  id: "low" | "moderate" | "considerable" | "high" | "extreme";
  label: string;
  color: string;
  rgba: readonly [number, number, number, number];
}

export interface TerrariumPointAnalysis {
  elevationM: number;
  slopeDeg: number;
  aspectDeg: number;
  aspectLabel: CompassAspectLabel;
  avalancheBand: AvalancheSlopeBand;
}

const AVALANCHE_SLOPE_BANDS = {
  low: {
    id: "low",
    label: "<30°",
    color: "#64748b",
    rgba: [0, 0, 0, 0],
  },
  moderate: {
    id: "moderate",
    label: "30°–34°",
    color: "#eab308",
    rgba: [250, 204, 21, Math.round(0.42 * 255)],
  },
  considerable: {
    id: "considerable",
    label: "35°–39°",
    color: "#f97316",
    rgba: [249, 115, 22, Math.round(0.52 * 255)],
  },
  high: {
    id: "high",
    label: "40°–45°",
    color: "#ef4444",
    rgba: [239, 68, 68, Math.round(0.6 * 255)],
  },
  extreme: {
    id: "extreme",
    label: ">45°",
    color: "#a855f7",
    rgba: [168, 85, 247, Math.round(0.58 * 255)],
  },
} as const satisfies Record<string, AvalancheSlopeBand>;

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

/**
 * Maps an azimuth angle in degrees (0° = North, clockwise) to an 8-point compass label.
 */
export function compassAspectLabel(degrees: number): CompassAspectLabel {
  if (!Number.isFinite(degrees)) {
    return "N";
  }
  const normalized = ((degrees % 360) + 360) % 360;
  return COMPASS_LABELS[Math.round(normalized / 45) % 8] ?? "N";
}

/**
 * Classifies a slope angle (degrees) into its avalanche terrain band and overlay RGBA.
 */
export function getAvalancheSlopeBand(slopeDeg: number): AvalancheSlopeBand {
  if (slopeDeg < 30) {
    return AVALANCHE_SLOPE_BANDS.low;
  }
  if (slopeDeg < 35) {
    return AVALANCHE_SLOPE_BANDS.moderate;
  }
  if (slopeDeg < 40) {
    return AVALANCHE_SLOPE_BANDS.considerable;
  }
  if (slopeDeg <= 45) {
    return AVALANCHE_SLOPE_BANDS.high;
  }
  return AVALANCHE_SLOPE_BANDS.extreme;
}

export function getSlopeColorRgba(slopeDeg: number): readonly [number, number, number, number] {
  return getAvalancheSlopeBand(slopeDeg).rgba;
}

function decodeTerrariumPixelAt(
  demRgba: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): number {
  const base = (y * width + x) * 4;
  return decodeTerrariumElevationM(
    demRgba[base] ?? 0,
    demRgba[base + 1] ?? 0,
    demRgba[base + 2] ?? 0,
  );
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

interface TerrainGradientMetrics {
  slopeDeg: number;
  aspectDeg: number;
  aspectCos: number;
  gradMag: number;
}

function computeTerrainGradient(
  zLeft: number,
  zRight: number,
  zUp: number,
  zDown: number,
  dxMeters: number,
  dyMeters: number,
): TerrainGradientMetrics {
  if (dxMeters <= 0 || dyMeters <= 0) {
    return { slopeDeg: 0, aspectDeg: 0, aspectCos: 1, gradMag: 0 };
  }
  const dzdx = (zRight - zLeft) / dxMeters;
  const dzdy = (zDown - zUp) / dyMeters;
  const gradMag = Math.hypot(dzdx, dzdy);
  if (gradMag === 0) {
    return { slopeDeg: 0, aspectDeg: 0, aspectCos: 1, gradMag: 0 };
  }
  const slopeDeg = Math.atan(gradMag) * RAD_TO_DEG;
  // In image coordinates +y points south, so atan2(-dzdx, dzdy) gives clockwise azimuth from North.
  const rawAspectDeg = Math.atan2(-dzdx, dzdy) * RAD_TO_DEG;
  const aspectDeg = ((rawAspectDeg % 360) + 360) % 360;
  const aspectCos = dzdy / gradMag;
  return { slopeDeg, aspectDeg, aspectCos, gradMag };
}

function computeSlopeAngleFromElevations(
  elev: Float32Array,
  width: number,
  height: number,
  tileZ: number,
  tileY: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  if (width < 2 || height < 2) {
    return out;
  }

  const modRgba = AVALANCHE_SLOPE_BANDS.moderate.rgba;
  const conRgba = AVALANCHE_SLOPE_BANDS.considerable.rgba;
  const highRgba = AVALANCHE_SLOPE_BANDS.high.rgba;
  const extRgba = AVALANCHE_SLOPE_BANDS.extreme.rgba;

  const lastX = width - 1;
  const lastY = height - 1;

  for (let py = 0; py < height; py += 1) {
    const metersPerPixel = computeTileRowMetersPerPixel(tileZ, tileY, py, width, height);
    const inv1Dx = 1 / metersPerPixel;
    const inv2Dx = 0.5 / metersPerPixel;
    const yPrev = py > 0 ? py - 1 : 0;
    const yNext = py < lastY ? py + 1 : lastY;
    const invDy = 1 / ((yNext - yPrev) * metersPerPixel);

    const rowOffset = py * width;
    const upOffset = yPrev * width;
    const downOffset = yNext * width;

    for (let px = 0; px < width; px += 1) {
      const xPrev = px > 0 ? px - 1 : 0;
      const xNext = px < lastX ? px + 1 : lastX;
      const invDx = xNext - xPrev === 2 ? inv2Dx : inv1Dx;

      const dzdx = (elev[rowOffset + xNext]! - elev[rowOffset + xPrev]!) * invDx;
      const dzdy = (elev[downOffset + px]! - elev[upOffset + px]!) * invDy;
      const gradMagSq = dzdx * dzdx + dzdy * dzdy;

      if (gradMagSq < TAN_30_SQ) {
        continue;
      }

      const outIdx = (rowOffset + px) * 4;
      let rgba: readonly [number, number, number, number];
      if (gradMagSq < TAN_35_SQ) {
        rgba = modRgba;
      } else if (gradMagSq < TAN_40_SQ) {
        rgba = conRgba;
      } else if (gradMagSq <= TAN_45_SQ) {
        rgba = highRgba;
      } else {
        rgba = extRgba;
      }
      out[outIdx] = rgba[0];
      out[outIdx + 1] = rgba[1];
      out[outIdx + 2] = rgba[2];
      out[outIdx + 3] = rgba[3];
    }
  }

  return out;
}

export function computeSlopeAngleTileRgba(
  demRgba: Uint8ClampedArray,
  width: number,
  height: number,
  tileZ: number,
  tileY: number,
): Uint8ClampedArray {
  if (width < 2 || height < 2) {
    return new Uint8ClampedArray(width * height * 4);
  }
  const elev = decodeTerrariumElevations(demRgba, width * height);
  return computeSlopeAngleFromElevations(elev, width, height, tileZ, tileY);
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

function computeAspectFromElevations(
  elev: Float32Array,
  width: number,
  height: number,
  tileZ?: number,
  tileY?: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  if (width < 2 || height < 2) {
    return out;
  }

  const useMercatorScale = tileZ !== undefined && tileY !== undefined;
  const lastX = width - 1;
  const lastY = height - 1;

  for (let py = 0; py < height; py += 1) {
    const metersPerPixel = useMercatorScale
      ? computeTileRowMetersPerPixel(tileZ, tileY, py, width, height)
      : DEFAULT_ASPECT_METERS_PER_PIXEL;
    const inv1Dx = 1 / metersPerPixel;
    const inv2Dx = 0.5 / metersPerPixel;
    const yPrev = py > 0 ? py - 1 : 0;
    const yNext = py < lastY ? py + 1 : lastY;
    const invDy = 1 / ((yNext - yPrev) * metersPerPixel);

    const rowOffset = py * width;
    const upOffset = yPrev * width;
    const downOffset = yNext * width;

    for (let px = 0; px < width; px += 1) {
      const xPrev = px > 0 ? px - 1 : 0;
      const xNext = px < lastX ? px + 1 : lastX;
      const invDx = xNext - xPrev === 2 ? inv2Dx : inv1Dx;

      const dzdx = (elev[rowOffset + xNext]! - elev[rowOffset + xPrev]!) * invDx;
      const dzdy = (elev[downOffset + px]! - elev[upOffset + px]!) * invDy;
      const gradMagSq = dzdx * dzdx + dzdy * dzdy;

      if (gradMagSq < TAN_8_SQ) {
        continue;
      }

      const aspectCos = dzdy / Math.sqrt(gradMagSq);
      const outIdx = (rowOffset + px) * 4;
      if (aspectCos >= 0.707) {
        out[outIdx] = 2;
        out[outIdx + 1] = 132;
        out[outIdx + 2] = 199;
        out[outIdx + 3] = 135;
      } else if (aspectCos >= 0.382) {
        out[outIdx] = 56;
        out[outIdx + 1] = 189;
        out[outIdx + 2] = 248;
        out[outIdx + 3] = 95;
      } else if (aspectCos <= -0.707) {
        out[outIdx] = 245;
        out[outIdx + 1] = 158;
        out[outIdx + 2] = 11;
        out[outIdx + 3] = 135;
      } else if (aspectCos <= -0.382) {
        out[outIdx] = 251;
        out[outIdx + 1] = 191;
        out[outIdx + 2] = 36;
        out[outIdx + 3] = 95;
      } else {
        out[outIdx] = 100;
        out[outIdx + 1] = 116;
        out[outIdx + 2] = 139;
        out[outIdx + 3] = 55;
      }
    }
  }

  return out;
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
  if (width < 2 || height < 2) {
    return new Uint8ClampedArray(width * height * 4);
  }
  const elev = decodeTerrariumElevations(terrariumRgba, width * height);
  return computeAspectFromElevations(elev, width, height, tileZ, tileY);
}

/**
 * Analyzes elevation, slope angle, compass aspect, and avalanche terrain band
 * for a single pixel `(px, py)` inside a decoded Terrarium DEM tile.
 */
export function analyzeTerrariumPointFromTile(
  terrariumRgba: Uint8ClampedArray,
  width: number,
  height: number,
  px: number,
  py: number,
  tileZ: number,
  tileY: number,
): TerrariumPointAnalysis {
  if (width < 1 || height < 1) {
    return {
      elevationM: 0,
      slopeDeg: 0,
      aspectDeg: 0,
      aspectLabel: "N",
      avalancheBand: getAvalancheSlopeBand(0),
    };
  }

  const clampedX = Math.max(0, Math.min(width - 1, Math.floor(px)));
  const clampedY = Math.max(0, Math.min(height - 1, Math.floor(py)));
  const elevationM = decodeTerrariumPixelAt(terrariumRgba, width, clampedX, clampedY);

  if (width < 2 || height < 2) {
    return {
      elevationM,
      slopeDeg: 0,
      aspectDeg: 0,
      aspectLabel: "N",
      avalancheBand: getAvalancheSlopeBand(0),
    };
  }

  const xPrev = clampedX > 0 ? clampedX - 1 : 0;
  const xNext = clampedX < width - 1 ? clampedX + 1 : width - 1;
  const yPrev = clampedY > 0 ? clampedY - 1 : 0;
  const yNext = clampedY < height - 1 ? clampedY + 1 : height - 1;

  const metersPerPixel = computeTileRowMetersPerPixel(tileZ, tileY, clampedY, width, height);
  const dxMeters = (xNext - xPrev) * metersPerPixel;
  const dyMeters = (yNext - yPrev) * metersPerPixel;

  const { slopeDeg, aspectDeg } = computeTerrainGradient(
    decodeTerrariumPixelAt(terrariumRgba, width, xPrev, clampedY),
    decodeTerrariumPixelAt(terrariumRgba, width, xNext, clampedY),
    decodeTerrariumPixelAt(terrariumRgba, width, clampedX, yPrev),
    decodeTerrariumPixelAt(terrariumRgba, width, clampedX, yNext),
    dxMeters,
    dyMeters,
  );

  return {
    elevationM,
    slopeDeg,
    aspectDeg,
    aspectLabel: compassAspectLabel(aspectDeg),
    avalancheBand: getAvalancheSlopeBand(slopeDeg),
  };
}

function computeSnowlineFromElevations(
  elev: Float32Array,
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
    const elevM = elev[i]!;
    if (elevM < lowerBandM) {
      continue;
    }
    const outIdx = i * 4;
    if (elevM <= upperBandM) {
      out[outIdx] = 14;
      out[outIdx + 1] = 165;
      out[outIdx + 2] = 233;
      out[outIdx + 3] = 190;
    } else {
      out[outIdx] = 224;
      out[outIdx + 1] = 242;
      out[outIdx + 2] = 254;
      out[outIdx + 3] = 115;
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
    const elevM =
      (terrariumRgba[base] ?? 0) * 256 +
      (terrariumRgba[base + 1] ?? 0) +
      (terrariumRgba[base + 2] ?? 0) / 256 -
      32768;

    if (elevM < lowerBandM) {
      continue;
    }
    if (elevM <= upperBandM) {
      out[base] = 14;
      out[base + 1] = 165;
      out[base + 2] = 233;
      out[base + 3] = 190;
    } else {
      out[base] = 224;
      out[base + 1] = 242;
      out[base + 2] = 254;
      out[base + 3] = 115;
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
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Failed to read Terrarium tile blob"));
    reader.readAsDataURL(blob);
  });
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Failed to decode Terrarium tile image"));
    img.src = dataUrl;
  });
}

export interface DecodedTerrariumTile {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  elevations?: Float32Array;
}

function getOrDecodeTileElevations(tile: DecodedTerrariumTile): Float32Array {
  if (!tile.elevations) {
    tile.elevations = decodeTerrariumElevations(tile.rgba, tile.width * tile.height);
  }
  return tile.elevations;
}

async function decodeTerrariumBlobToRgba(blob: Blob): Promise<DecodedTerrariumTile> {
  const image = await decodeTileImage(blob);
  try {
    const width = image.width || 256;
    const height = image.height || 256;
    if (width < 2 || height < 2) {
      return { rgba: new Uint8ClampedArray(0), width, height };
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
    return { rgba: demData.data, width, height };
  } finally {
    if ("close" in image && typeof image.close === "function") {
      image.close();
    }
  }
}

async function encodeOverlayTilePng(
  overlayRgba: Uint8ClampedArray,
  width: number,
  height: number,
): Promise<ArrayBuffer> {
  if (width < 2 || height < 2) {
    const emptyCanvas = createRenderCanvas(256, 256);
    // An OffscreenCanvas without a rendering context throws when encoded.
    emptyCanvas.getContext("2d");
    return canvasToPngArrayBuffer(emptyCanvas);
  }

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
}

async function fetchTerrariumTileBlob(
  tileZ: number,
  tileX: number,
  tileY: number,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<Blob> {
  const terrariumUrl = TERRARIUM_TILE_URL.replace("{z}", String(tileZ))
    .replace("{x}", String(tileX))
    .replace("{y}", String(tileY));

  const response = await fetchImpl(terrariumUrl, signal ? { signal } : undefined);
  if (!response.ok) {
    throw new Error(`Terrarium tile fetch failed (${response.status})`);
  }
  return response.blob();
}

interface InFlightTerrariumTile {
  controller: AbortController;
  promise: Promise<DecodedTerrariumTile>;
  activeCallers: number;
}

const terrariumTileCache = new Map<string, DecodedTerrariumTile>();
const inFlightTerrariumTiles = new Map<string, InFlightTerrariumTile>();

/** Clears the shared decoded Terrarium DEM tile LRU cache and in-flight coalescing map. */
export function clearTerrariumTileCache(): void {
  terrariumTileCache.clear();
  inFlightTerrariumTiles.clear();
}

function setBoundedTerrariumTile(cacheKey: string, tile: DecodedTerrariumTile): void {
  terrariumTileCache.delete(cacheKey);
  while (terrariumTileCache.size >= TERRARIUM_TILE_CACHE_MAX) {
    const oldestKey = terrariumTileCache.keys().next().value;
    if (oldestKey === undefined) break;
    terrariumTileCache.delete(oldestKey);
  }
  terrariumTileCache.set(cacheKey, tile);
}

function abortErrorForTile(signal: AbortSignal): DOMException {
  if (signal.reason instanceof DOMException && signal.reason.name === "AbortError") {
    return signal.reason;
  }
  return new DOMException("The operation was aborted.", "AbortError");
}

export interface LoadTerrariumTileOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  decodeBlob?: (blob: Blob) => Promise<DecodedTerrariumTile>;
}

/**
 * Loads a decoded Terrarium DEM tile through the shared LRU cache and refcounted
 * cancellation-safe in-flight coalescing table so `slope://`, `aspect://`, `snowline://`,
 * and `sampleTerrariumPoint` share a single network fetch and canvas decode per `{z}/{x}/{y}`.
 */
export function loadDecodedTerrariumTile(
  tileZ: number,
  tileX: number,
  tileY: number,
  options: LoadTerrariumTileOptions = {},
): Promise<DecodedTerrariumTile> {
  const { signal, fetchImpl = fetch, decodeBlob = decodeTerrariumBlobToRgba } = options;
  if (signal?.aborted) {
    return Promise.reject(abortErrorForTile(signal));
  }

  const cacheKey = `${tileZ}/${tileX}/${tileY}`;
  const cached = terrariumTileCache.get(cacheKey);
  if (cached) {
    // Refresh LRU recency on hit.
    terrariumTileCache.delete(cacheKey);
    terrariumTileCache.set(cacheKey, cached);
    return Promise.resolve(cached);
  }

  let entry = inFlightTerrariumTiles.get(cacheKey);
  if (!entry) {
    const controller = new AbortController();
    const created: InFlightTerrariumTile = {
      controller,
      promise: Promise.resolve({ rgba: new Uint8ClampedArray(0), width: 0, height: 0 }),
      activeCallers: 0,
    };
    created.promise = (async () => {
      const blob = await fetchTerrariumTileBlob(tileZ, tileX, tileY, controller.signal, fetchImpl);
      const tile = await decodeBlob(blob);
      if (tile.width >= 2 && tile.height >= 2) {
        setBoundedTerrariumTile(cacheKey, tile);
      }
      return tile;
    })().finally(() => {
      if (inFlightTerrariumTiles.get(cacheKey) === created) {
        inFlightTerrariumTiles.delete(cacheKey);
      }
    });
    inFlightTerrariumTiles.set(cacheKey, created);
    entry = created;
  }

  entry.activeCallers += 1;

  return new Promise<DecodedTerrariumTile>((resolve, reject) => {
    let settled = false;

    const release = (): boolean => {
      if (settled) return false;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      entry.activeCallers = Math.max(0, entry.activeCallers - 1);
      return true;
    };

    const onAbort = () => {
      if (!release()) return;
      if (entry.activeCallers === 0) {
        if (inFlightTerrariumTiles.get(cacheKey) === entry) {
          inFlightTerrariumTiles.delete(cacheKey);
        }
        entry.controller.abort();
      }
      reject(abortErrorForTile(signal!));
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    entry.promise.then(
      (tile) => {
        if (!release()) return;
        resolve(tile);
      },
      (err) => {
        if (!release()) return;
        reject(err);
      },
    );
  });
}

function latLonToTilePixel(
  lat: number,
  lon: number,
  zoom: number,
): { tileZ: number; tileX: number; tileY: number; fracX: number; fracY: number } {
  const tileZ = Math.max(0, Math.min(15, Math.round(zoom)));
  const numTiles = 2 ** tileZ;
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  const normalizedLon = ((((lon + 180) % 360) + 360) % 360) / 360;
  const xPos = Math.min(numTiles - 1e-9, Math.max(0, normalizedLon * numTiles));
  const latRad = clampedLat * DEG_TO_RAD;
  const yNorm = (1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2;
  const yPos = Math.min(numTiles - 1e-9, Math.max(0, yNorm * numTiles));

  const tileX = Math.floor(xPos);
  const tileY = Math.floor(yPos);
  return {
    tileZ,
    tileX,
    tileY,
    fracX: xPos - tileX,
    fracY: yPos - tileY,
  };
}

/**
 * Fetches the Terrarium DEM tile containing `(lat, lon)` at `zoom` (default 12),
 * decodes its pixel RGBA via canvas, and returns point elevation, slope, aspect,
 * and avalanche terrain band, or `null` gracefully if offline or unavailable.
 */
export async function sampleTerrariumPoint(
  lat: number,
  lon: number,
  zoom = 12,
  signal?: AbortSignal,
): Promise<TerrariumPointAnalysis | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || typeof fetch === "undefined") {
    return null;
  }
  if (typeof OffscreenCanvas === "undefined" && typeof document === "undefined") {
    return null;
  }

  const { tileZ, tileX, tileY, fracX, fracY } = latLonToTilePixel(lat, lon, zoom);

  try {
    const tile = await loadDecodedTerrariumTile(tileZ, tileX, tileY, { signal });
    if (tile.width < 2 || tile.height < 2) {
      return null;
    }

    const px = Math.min(tile.width - 1, Math.max(0, Math.floor(fracX * tile.width)));
    const py = Math.min(tile.height - 1, Math.max(0, Math.floor(fracY * tile.height)));
    return analyzeTerrariumPointFromTile(tile.rgba, tile.width, tile.height, px, py, tileZ, tileY);
  } catch {
    return null;
  }
}

function parseProtocolTileCoords(
  url: string,
  scheme: string,
): { tileZ: number; tileX: number; tileY: number } {
  const match = PROTOCOL_COORDS_RE.exec(url);
  if (!match || match[1] !== scheme) {
    throw new Error(`Invalid ${scheme} tile URL: ${url}`);
  }
  return {
    tileZ: Number(match[2]),
    tileX: Number(match[3]),
    tileY: Number(match[4]),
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
    const tile = await loadDecodedTerrariumTile(tileZ, tileX, tileY, {
      signal: abortController.signal,
    });
    if (tile.width < 2 || tile.height < 2) {
      return { data: await encodeOverlayTilePng(new Uint8ClampedArray(0), tile.width, tile.height) };
    }
    const overlay = computeSlopeAngleFromElevations(
      getOrDecodeTileElevations(tile),
      tile.width,
      tile.height,
      tileZ,
      tileY,
    );
    return { data: await encodeOverlayTilePng(overlay, tile.width, tile.height) };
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
    const tile = await loadDecodedTerrariumTile(tileZ, tileX, tileY, {
      signal: abortController.signal,
    });
    if (tile.width < 2 || tile.height < 2) {
      return { data: await encodeOverlayTilePng(new Uint8ClampedArray(0), tile.width, tile.height) };
    }
    const overlay = computeAspectFromElevations(
      getOrDecodeTileElevations(tile),
      tile.width,
      tile.height,
      tileZ,
      tileY,
    );
    return { data: await encodeOverlayTilePng(overlay, tile.width, tile.height) };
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

    const tile = await loadDecodedTerrariumTile(tileZ, tileX, tileY, {
      signal: abortController.signal,
    });
    if (tile.width < 2 || tile.height < 2) {
      return { data: await encodeOverlayTilePng(new Uint8ClampedArray(0), tile.width, tile.height) };
    }
    const overlay = computeSnowlineFromElevations(
      getOrDecodeTileElevations(tile),
      tile.width,
      tile.height,
      snowLineM,
    );
    return { data: await encodeOverlayTilePng(overlay, tile.width, tile.height) };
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

let cachedWebGLSupport: boolean | null = null;

export function supportsWebGL(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (cachedWebGLSupport !== null) {
    return cachedWebGLSupport;
  }
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ??
      canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false }) ??
      canvas.getContext("experimental-webgl", { failIfMajorPerformanceCaveat: false });
    if (gl && "getExtension" in gl) {
      const loseContext = (
        gl as WebGLRenderingContext | WebGL2RenderingContext
      ).getExtension("WEBGL_lose_context");
      loseContext?.loseContext();
    }
    cachedWebGLSupport = Boolean(gl);
    return cachedWebGLSupport;
  } catch {
    cachedWebGLSupport = false;
    return false;
  }
}
