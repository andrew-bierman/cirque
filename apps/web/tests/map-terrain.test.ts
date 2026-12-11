import { describe, expect, test } from "bun:test";
import {
  analyzeTerrariumPointFromTile,
  compassAspectLabel,
  computeAspectTileRgba,
  computeSlopeAngleTileRgba,
  computeSnowlineTileRgba,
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

function createSyntheticDem(
  size: number,
  elevationAt: (x: number, y: number) => number,
): Uint8ClampedArray {
  const dem = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const [r, g, b] = encodeTerrariumPixel(elevationAt(x, y));
      const idx = (y * size + x) * 4;
      dem[idx] = r;
      dem[idx + 1] = g;
      dem[idx + 2] = b;
      dem[idx + 3] = 255;
    }
  }
  return dem;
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

  test("computes aspect shading (flat transparent, North powder blue, South solar amber, East/West slate)", () => {
    const size = 6;
    const centerIdx = (3 * size + 3) * 4;

    // Flat (<8°): 2m rise per 30m px -> ~3.8° slope
    const flatDem = createSyntheticDem(size, (_x, y) => 2500 + y * 2);
    const flatOut = computeAspectTileRgba(flatDem, size, size);
    expect(flatOut[centerIdx + 3]).toBe(0);

    // North-facing slope: ridge to the south (y increases -> elevation increases)
    const northDem = createSyntheticDem(size, (_x, y) => 2500 + y * 20);
    const northOut = computeAspectTileRgba(northDem, size, size);
    expect(Array.from(northOut.slice(centerIdx, centerIdx + 4))).toEqual([2, 132, 199, 135]);

    // South-facing slope: ridge to the north (y increases -> elevation decreases)
    const southDem = createSyntheticDem(size, (_x, y) => 2800 - y * 20);
    const southOut = computeAspectTileRgba(southDem, size, size);
    expect(Array.from(southOut.slice(centerIdx, centerIdx + 4))).toEqual([245, 158, 11, 135]);

    // East-facing slope: ridge to the west (x increases -> elevation decreases)
    const eastDem = createSyntheticDem(size, (x) => 2800 - x * 20);
    const eastOut = computeAspectTileRgba(eastDem, size, size);
    expect(Array.from(eastOut.slice(centerIdx, centerIdx + 4))).toEqual([100, 116, 139, 55]);
  });

  test("computes live snow-line contour band and alpine snowpack glaze", () => {
    const size = 3;
    const snowLineM = 2400;
    // Row 0: 2200m (below snowLineM - 45 -> transparent)
    // Row 1: 2400m (within ±45m -> cyan snow-line contour)
    // Row 2: 2700m (above snowLineM + 45 -> alpine snowpack glaze)
    const elevations = [2200, 2400, 2700];
    const dem = createSyntheticDem(size, (_x, y) => elevations[y] ?? 2400);
    const snowOut = computeSnowlineTileRgba(dem, size, size, snowLineM);

    const belowIdx = (0 * size + 1) * 4;
    const bandIdx = (1 * size + 1) * 4;
    const aboveIdx = (2 * size + 1) * 4;

    expect(snowOut[belowIdx + 3]).toBe(0);
    expect(Array.from(snowOut.slice(bandIdx, bandIdx + 4))).toEqual([14, 165, 233, 190]);
    expect(Array.from(snowOut.slice(aboveIdx, aboveIdx + 4))).toEqual([224, 242, 254, 115]);
  });

  test("creates closed geodesic halo rings", () => {
    const ring = createGeoCircleRing(-111.638, 40.588, 10_000, 16);
    expect(ring).toHaveLength(17);
    expect(ring[0][0]).toBeCloseTo(ring[16][0], 6);
    expect(ring[0][1]).toBeCloseTo(ring[16][1], 6);
  });

  test("maps azimuth degrees to 8-point compass aspect labels", () => {
    expect(compassAspectLabel(0)).toBe("N");
    expect(compassAspectLabel(22)).toBe("N");
    expect(compassAspectLabel(45)).toBe("NE");
    expect(compassAspectLabel(90)).toBe("E");
    expect(compassAspectLabel(135)).toBe("SE");
    expect(compassAspectLabel(180)).toBe("S");
    expect(compassAspectLabel(225)).toBe("SW");
    expect(compassAspectLabel(270)).toBe("W");
    expect(compassAspectLabel(315)).toBe("NW");
    expect(compassAspectLabel(355)).toBe("N");
    expect(compassAspectLabel(-45)).toBe("NW");
    expect(compassAspectLabel(Number.NaN)).toBe("N");
  });

  test("analyzes Terrarium point elevation, slope, aspect, and avalanche band", () => {
    const size = 8;
    const tileZ = 12;
    const tileY = 1541;
    const px = 4;
    const py = 4;
    const numTiles = 2 ** tileZ;
    const n = Math.PI - (2 * Math.PI * (tileY + (py + 0.5) / size)) / numTiles;
    const latRad = Math.atan(Math.sinh(n));
    const metersPerPixel = (40_075_016.685_578_49 * Math.cos(latRad)) / (size * numTiles);

    // 1) Flat terrain at 2500m
    const flatDem = createSyntheticDem(size, () => 2500);
    const flat = analyzeTerrariumPointFromTile(flatDem, size, size, px, py, tileZ, tileY);
    expect(flat.elevationM).toBeCloseTo(2500, 1);
    expect(flat.slopeDeg).toBe(0);
    expect(flat.avalancheBand.id).toBe("low");
    expect(flat.avalancheBand.label).toBe("<30°");

    // 2) North-facing ~35° slope (ridge to the south: +y increases elevation)
    const northSlopeDeg = 35.2;
    const northGrade = Math.tan((northSlopeDeg * Math.PI) / 180);
    const northDem = createSyntheticDem(
      size,
      (_x, y) => 2600 + y * metersPerPixel * northGrade,
    );
    const north = analyzeTerrariumPointFromTile(northDem, size, size, px, py, tileZ, tileY);
    expect(north.elevationM).toBeCloseTo(2600 + py * metersPerPixel * northGrade, 0);
    expect(north.slopeDeg).toBeCloseTo(northSlopeDeg, 1);
    expect(north.aspectDeg).toBeCloseTo(0, 1);
    expect(north.aspectLabel).toBe("N");
    expect(north.avalancheBand.id).toBe("considerable");
    expect(north.avalancheBand.label).toBe("35°–39°");

    // 3) South-facing 25° slope (ridge to the north: +y decreases elevation)
    const southGrade = Math.tan((25 * Math.PI) / 180);
    const southDem = createSyntheticDem(
      size,
      (_x, y) => 4500 - y * metersPerPixel * southGrade,
    );
    const south = analyzeTerrariumPointFromTile(southDem, size, size, px, py, tileZ, tileY);
    expect(south.elevationM).toBeCloseTo(4500 - py * metersPerPixel * southGrade, 0);
    expect(south.slopeDeg).toBeCloseTo(25, 1);
    expect(south.aspectDeg).toBeCloseTo(180, 1);
    expect(south.aspectLabel).toBe("S");
    expect(south.avalancheBand.id).toBe("low");
  });
});
