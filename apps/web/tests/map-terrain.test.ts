import { describe, expect, test } from "bun:test";
import {
  computeSlopeAngleTileRgba,
  createGeoCircleRing,
  decodeTerrariumElevationM,
  getSlopeColorRgba,
} from "../src/lib/map-terrain";

function encodeTerrariumPixel(elevationM: number): [number, number, number] {
  const shifted = elevationM + 32768;
  const r = Math.floor(shifted / 256);
  const g = Math.floor(shifted - r * 256);
  const b = Math.round((shifted - r * 256 - g) * 256);
  return [r, g, b];
}

describe("map-terrain", () => {
  test("decodes Terrarium RGB elevation accurately", () => {
    expect(decodeTerrariumElevationM(128, 0, 0)).toBe(0);
    const [r, g, b] = encodeTerrariumPixel(3050.5);
    expect(decodeTerrariumElevationM(r, g, b)).toBeCloseTo(3050.5, 1);
  });

  test("classifies avalanche slope bands accurately", () => {
    expect(getSlopeColorRgba(20)[3]).toBe(0);
    expect(getSlopeColorRgba(29.9)[3]).toBe(0);
    expect(getSlopeColorRgba(32)).toEqual([250, 204, 21, 107]);
    expect(getSlopeColorRgba(37)).toEqual([249, 115, 22, 133]);
    expect(getSlopeColorRgba(42)).toEqual([239, 68, 68, 153]);
    expect(getSlopeColorRgba(52)).toEqual([168, 85, 247, 148]);
  });

  test("computes slope angle shading from Terrarium DEM tile", () => {
    const size = 8;
    const dem = new Uint8ClampedArray(size * size * 4);
    // At zoom 12, tile y=1541 (near 40.6°N), metersPerPixel ~ 29m / (8/256) => ~925m/px for 8px tile
    // Compute exact horizontal resolution matching computeSlopeAngleTileRgba for z=12, y=1541
    const numTiles = 2 ** 12;
    const n = Math.PI - (2 * Math.PI * (1541 + 0.5)) / numTiles;
    const latRad = Math.atan(Math.sinh(n));
    const metersPerPixel = (40_075_016.685_578_49 * Math.cos(latRad)) / (size * numTiles);

    // Create a ~38° slope along x-axis (tan(38°) ≈ 0.7813)
    const grade = Math.tan((38 * Math.PI) / 180);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const elev = 2500 + x * metersPerPixel * grade;
        const [r, g, b] = encodeTerrariumPixel(elev);
        const idx = (y * size + x) * 4;
        dem[idx] = r;
        dem[idx + 1] = g;
        dem[idx + 2] = b;
        dem[idx + 3] = 255;
      }
    }

    const slopeOut = computeSlopeAngleTileRgba(dem, size, size, 12, 1541);
    // Interior pixel (4, 4) should be classified in the 35°-39° orange band
    const centerIdx = (4 * size + 4) * 4;
    expect(Array.from(slopeOut.slice(centerIdx, centerIdx + 4))).toEqual([249, 115, 22, 133]);
  });

  test("creates closed geodesic halo rings", () => {
    const ring = createGeoCircleRing(-111.638, 40.588, 10_000, 16);
    expect(ring).toHaveLength(17);
    expect(ring[0][0]).toBeCloseTo(ring[16][0], 6);
    expect(ring[0][1]).toBeCloseTo(ring[16][1], 6);
  });
});
