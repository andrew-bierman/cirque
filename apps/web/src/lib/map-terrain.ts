import { addProtocol, type RequestParameters } from "maplibre-gl";

export const TERRARIUM_TILE_URL =
  "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
export const SATELLITE_TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
export const TOPO_TILE_URL = "https://a.tile.opentopomap.org/{z}/{x}/{y}.png";
export const OPENSKIMAP_TILE_URL = "https://tiles.opensnowmap.org/pistes/{z}/{x}/{y}.png";

const EARTH_CIRCUMFERENCE_M = 40_075_016.685_578_49;
const EARTH_RADIUS_M = 6_371_008.8;
const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;

export const SLOPE_ANGLE_LEGEND = [
  { label: "30°–34°", color: "rgba(250, 204, 21, 0.85)" },
  { label: "35°–39°", color: "rgba(249, 115, 22, 0.88)" },
  { label: "40°–45°", color: "rgba(239, 68, 68, 0.90)" },
  { label: ">45°", color: "rgba(168, 85, 247, 0.88)" },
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

  const pixelCount = width * height;
  const elev = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    const base = i * 4;
    elev[i] = decodeTerrariumElevationM(
      demRgba[base] ?? 0,
      demRgba[base + 1] ?? 0,
      demRgba[base + 2] ?? 0,
    );
  }

  const numTiles = 2 ** tileZ;

  for (let py = 0; py < height; py += 1) {
    const n = Math.PI - (2 * Math.PI * (tileY + (py + 0.5) / height)) / numTiles;
    const latRad = Math.atan(Math.sinh(n));
    const metersPerPixel = Math.max(
      0.25,
      (EARTH_CIRCUMFERENCE_M * Math.cos(latRad)) / (width * numTiles),
    );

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

      const [r, g, b, a] = getSlopeColorRgba(slopeDeg);
      if (a > 0) {
        const outIdx = (py * width + px) * 4;
        out[outIdx] = r;
        out[outIdx + 1] = g;
        out[outIdx + 2] = b;
        out[outIdx + 3] = a;
      }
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
        reject(new Error("Failed to encode slope tile PNG"));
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

async function renderSlopeTilePng(
  blob: Blob,
  tileZ: number,
  tileY: number,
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
      throw new Error("2D canvas context unavailable for slope calculation");
    }

    srcCtx.drawImage(image, 0, 0, width, height);
    const demData = srcCtx.getImageData(0, 0, width, height);
    const slopeRgba = computeSlopeAngleTileRgba(demData.data, width, height, tileZ, tileY);

    const outCanvas = createRenderCanvas(width, height);
    const outCtx = outCanvas.getContext("2d") as
      | OffscreenCanvasRenderingContext2D
      | CanvasRenderingContext2D
      | null;
    if (!outCtx) {
      throw new Error("2D canvas output context unavailable for slope tile");
    }

    const outImageData = outCtx.createImageData(width, height);
    outImageData.data.set(slopeRgba);
    outCtx.putImageData(outImageData, 0, 0);

    return canvasToPngArrayBuffer(outCanvas);
  } finally {
    if ("close" in image && typeof image.close === "function") {
      image.close();
    }
  }
}

let slopeProtocolRegistered = false;

export function registerSlopeProtocol(): void {
  if (slopeProtocolRegistered) {
    return;
  }
  slopeProtocolRegistered = true;

  addProtocol("slope", async (params: RequestParameters, abortController: AbortController) => {
    const match = params.url.match(/^slope:\/\/(\d+)\/(\d+)\/(\d+)/);
    if (!match) {
      throw new Error(`Invalid slope tile URL: ${params.url}`);
    }

    const tileZ = Number(match[1]);
    const tileX = Number(match[2]);
    const tileY = Number(match[3]);

    const terrariumUrl = TERRARIUM_TILE_URL.replace("{z}", String(tileZ))
      .replace("{x}", String(tileX))
      .replace("{y}", String(tileY));

    const response = await fetch(terrariumUrl, { signal: abortController.signal });
    if (!response.ok) {
      throw new Error(`Terrarium tile fetch failed (${response.status})`);
    }

    const blob = await response.blob();
    const data = await renderSlopeTilePng(blob, tileZ, tileY);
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
