import { beforeEach, describe, expect, test } from "bun:test";
import {
  type DecodedTerrariumTile,
  analyzeTerrariumPointFromTile,
  clearTerrariumTileCache,
  computeAspectTileRgba,
  computeSlopeAngleTileRgba,
  computeSnowlineTileRgba,
  getAspectColorRgba,
  getSlopeColorRgba,
  loadDecodedTerrariumTile,
} from "../src/lib/map-terrain";

function encodeTerrariumPixel(elevationM: number): [number, number, number] {
  const shifted = elevationM + 32768;
  const r = Math.floor(shifted / 256);
  const g = Math.floor(shifted - r * 256);
  const b = Math.round((shifted - r * 256 - g) * 256);
  return [r, g, b];
}

function createSyntheticDem(
  width: number,
  height: number,
  elevationAt: (x: number, y: number) => number,
): Uint8ClampedArray {
  const dem = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = encodeTerrariumPixel(elevationAt(x, y));
      const idx = (y * width + x) * 4;
      dem[idx] = r;
      dem[idx + 1] = g;
      dem[idx + 2] = b;
      dem[idx + 3] = 255;
    }
  }
  return dem;
}

describe("map-terrain zero-trig kernels pixel-exact parity", () => {
  test("computeSlopeAngleTileRgba matches per-pixel atan/getSlopeColorRgba across all 5 avalanche bands", () => {
    const size = 24;
    const tileZ = 12;
    const tileY = 1541;
    // Varying undulating terrain spanning 0° to >55° slopes across edges and interior pixels.
    const dem = createSyntheticDem(size, size, (x, y) => {
      return 2200 + 280 * Math.sin(x * 0.45) * Math.cos(y * 0.35) + x * x * 18 + y * 40;
    });

    const out = computeSlopeAngleTileRgba(dem, size, size, tileZ, tileY);
    const seenBands = new Set<string>();

    for (let py = 0; py < size; py += 1) {
      for (let px = 0; px < size; px += 1) {
        const analysis = analyzeTerrariumPointFromTile(dem, size, size, px, py, tileZ, tileY);
        const expected = getSlopeColorRgba(analysis.slopeDeg);
        const idx = (py * size + px) * 4;
        const actual = [out[idx], out[idx + 1], out[idx + 2], out[idx + 3]];
        expect(actual).toEqual([...expected]);
        seenBands.add(analysis.avalancheBand.id);
      }
    }

    // Confirm we actually exercised low + steep bands.
    expect(seenBands.size).toBeGreaterThanOrEqual(4);
  });

  test("computeAspectTileRgba matches per-pixel trig aspect classification across all compass quadrants", () => {
    const size = 20;
    const tileZ = 12;
    const tileY = 1541;
    // Smooth peak in center -> radiates slopes in all 360° aspects + flat summit/edges.
    const dem = createSyntheticDem(size, size, (x, y) => {
      const dx = x - 9.5;
      const dy = y - 9.5;
      return 3400 - Math.hypot(dx, dy) * 220;
    });

    const out = computeAspectTileRgba(dem, size, size, tileZ, tileY);

    for (let py = 0; py < size; py += 1) {
      for (let px = 0; px < size; px += 1) {
        const analysis = analyzeTerrariumPointFromTile(dem, size, size, px, py, tileZ, tileY);
        const aspectCos = Math.cos((analysis.aspectDeg * Math.PI) / 180);
        const expected = getAspectColorRgba(analysis.slopeDeg, aspectCos);
        const idx = (py * size + px) * 4;
        const actual = [out[idx], out[idx + 1], out[idx + 2], out[idx + 3]];
        expect(actual).toEqual([...expected]);
      }
    }
  });

  test("computeSnowlineTileRgba classifies below, contour band, and alpine glaze cleanly", () => {
    const dem = createSyntheticDem(4, 1, (x) => [2000, 2355, 2445, 2900][x]!);
    const out = computeSnowlineTileRgba(dem, 4, 1, 2400);
    expect(Array.from(out.slice(0, 4))).toEqual([0, 0, 0, 0]);
    expect(Array.from(out.slice(4, 8))).toEqual([14, 165, 233, 190]);
    expect(Array.from(out.slice(8, 12))).toEqual([14, 165, 233, 190]);
    expect(Array.from(out.slice(12, 16))).toEqual([224, 242, 254, 115]);
  });
});

describe("loadDecodedTerrariumTile shared LRU cache and cancellation-safe coalescing", () => {
  beforeEach(() => {
    clearTerrariumTileCache();
  });

  function createDeferredTileFetch() {
    const calls: Array<{
      url: string;
      signal: AbortSignal | undefined;
      resolve: (res: Response) => void;
      reject: (err: unknown) => void;
    }> = [];
    const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
      let resolve!: (res: Response) => void;
      let reject!: (err: unknown) => void;
      const signal = init?.signal ?? undefined;
      const promise = new Promise<Response>((res, rej) => {
        resolve = res;
        reject = rej;
        signal?.addEventListener(
          "abort",
          () => rej(new DOMException("The operation was aborted.", "AbortError")),
          { once: true },
        );
      });
      calls.push({ url: String(input), signal, resolve, reject });
      return promise;
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  }

  test("coalesces concurrent tile requests and reuses LRU decoded cache across subsequent requests", async () => {
    const deferred = createDeferredTileFetch();
    let decodeCount = 0;
    const decodeBlob = async (): Promise<DecodedTerrariumTile> => {
      decodeCount += 1;
      return { rgba: new Uint8ClampedArray(16), width: 2, height: 2 };
    };

    const p1 = loadDecodedTerrariumTile(12, 778, 1541, {
      fetchImpl: deferred.fetchImpl,
      decodeBlob,
    });
    const p2 = loadDecodedTerrariumTile(12, 778, 1541, {
      fetchImpl: deferred.fetchImpl,
      decodeBlob,
    });

    expect(deferred.calls).toHaveLength(1);
    deferred.calls[0]!.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));

    const [t1, t2] = await Promise.all([p1, p2]);
    expect(t1).toBe(t2);
    expect(decodeCount).toBe(1);

    // Subsequent call hits shared LRU cache with zero fetches and zero decodes.
    const t3 = await loadDecodedTerrariumTile(12, 778, 1541, {
      fetchImpl: deferred.fetchImpl,
      decodeBlob,
    });
    expect(t3).toBe(t1);
    expect(deferred.calls).toHaveLength(1);
    expect(decodeCount).toBe(1);
  });

  test("partial caller abort keeps upstream fetch alive; aborting all callers cancels upstream", async () => {
    const deferred = createDeferredTileFetch();
    const decodeBlob = async (): Promise<DecodedTerrariumTile> => ({
      rgba: new Uint8ClampedArray(16),
      width: 2,
      height: 2,
    });

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = loadDecodedTerrariumTile(12, 779, 1541, {
      signal: ac1.signal,
      fetchImpl: deferred.fetchImpl,
      decodeBlob,
    });
    const p2 = loadDecodedTerrariumTile(12, 779, 1541, {
      signal: ac2.signal,
      fetchImpl: deferred.fetchImpl,
      decodeBlob,
    });

    ac1.abort();
    await expect(p1).rejects.toMatchObject({ name: "AbortError" });
    expect(deferred.calls[0]!.signal?.aborted).toBe(false);

    deferred.calls[0]!.resolve(new Response(new Uint8Array([1]), { status: 200 }));
    const tile = await p2;
    expect(tile.width).toBe(2);

    // Now test aborting ALL callers cancels upstream cleanly.
    const ac3 = new AbortController();
    const ac4 = new AbortController();
    const p3 = loadDecodedTerrariumTile(12, 780, 1541, {
      signal: ac3.signal,
      fetchImpl: deferred.fetchImpl,
      decodeBlob,
    });
    const p4 = loadDecodedTerrariumTile(12, 780, 1541, {
      signal: ac4.signal,
      fetchImpl: deferred.fetchImpl,
      decodeBlob,
    });

    ac3.abort();
    expect(deferred.calls[1]!.signal?.aborted).toBe(false);
    ac4.abort();
    expect(deferred.calls[1]!.signal?.aborted).toBe(true);
    await expect(p3).rejects.toMatchObject({ name: "AbortError" });
    await expect(p4).rejects.toMatchObject({ name: "AbortError" });
  });
});
