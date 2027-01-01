// Runs station-day cases (see build_cases.py) through the production forecast code.
// usage: bun run.ts cases.jsonl.gz out.jsonl [shard/of]
// `live` passes the US trained layer and `phys` does not. Since the layer was switched off for US
// resorts the two are the same on this branch; the served-versus-candidate comparison in README.md
// ran this file against main (`live`) and against the change (`phys`).
import { gunzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import * as wc from "../../../../packages/weather-core/src/index";
import { HORIZON_MODEL_WEIGHTS } from "../../../../packages/weather-core/src/calibration";
import { RESORTS_CATALOG } from "../../../../packages/contracts/src/index";
import { readServedWeights } from "../../../../packages/weather-core/evals/powder-days/eval";

type Block = Record<"p" | "t" | "rh" | "w" | "wd" | "g", Array<number | null>>;
interface Case {
  id: string; group: string; state: string; date: string; obs: number; pcpn: number | null;
  lat: number; lon: number; elev: number; startUtc: string;
  m: Record<string, Block>; t700?: Array<number | null>; fzl?: Array<number | null>;
  om?: Record<string, Array<number | null>>; ge?: Record<string, number>;
}
const ID = { ifs: "ecmwf_ifs025", hrrr: "ncep_hrrr_conus", nbm: "ncep_nbm_conus", gfs: "gfs_seamless" } as const;
const FIELD = { p: "precipitation", t: "temperature_2m", rh: "relative_humidity_2m", w: "wind_speed_10m", g: "wind_gusts_10m", wd: "wind_direction_10m" } as const;
const US = RESORTS_CATALOG.filter((r) => r.country === "US");
const weights = await readServedWeights();
const [casesPath, outPath, shard = "0/1"] = process.argv.slice(2);
const [shardK, shardN] = shard.split("/").map(Number) as [number, number];

function hash(s: string) { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; }
function site(c: Case) {
  const r = US[hash(c.id) % US.length]!;
  const band = (name: string) => ({ ...r.bands.mid, elevationM: c.elev, name });
  return { ...r, latitude: c.lat, longitude: c.lon, bands: { base: band("b"), mid: { ...r.bands.mid, elevationM: c.elev }, summit: band("s") } };
}
function times(c: Case) {
  const t0 = Date.parse(c.startUtc);
  return Array.from({ length: 24 }, (_, i) => new Date(t0 + i * 3_600_000).toISOString().slice(0, 16));
}
/** Open-Meteo shaped body. `cols` maps a production model id to the archive block that fills it. */
function body(c: Case, cols: Partial<Record<string, Block>>) {
  const hourly: Record<string, unknown> = { time: times(c) };
  for (const [id, b] of Object.entries(cols)) {
    if (!b) continue;
    for (const [k, f] of Object.entries(FIELD)) hourly[`${f}_${id}`] = b[k as keyof Block];
    if (c.t700) hourly[`temperature_700hPa_${id}`] = c.t700;
    if (c.fzl) hourly[`freezing_level_height_${id}`] = c.fzl;
  }
  return JSON.stringify({ latitude: c.lat, longitude: c.lon, elevation: c.elev, utc_offset_seconds: 0, timezone: "GMT", hourly });
}
function omBody(c: Case, keep?: string) {
  const hourly: Record<string, unknown> = { time: times(c) };
  for (const [k, v] of Object.entries(c.om!)) if (!keep || k.endsWith(`_${keep}`)) hourly[k] = v;
  return JSON.stringify({ latitude: c.lat, longitude: c.lon, elevation: c.elev, utc_offset_seconds: 0, timezone: "GMT", hourly });
}
async function run(c: Case, b: string, ml: boolean): Promise<[number, number, number] | null> {
  try {
    const f = await wc.generateResortForecast(site(c), {}, {
      now: new Date(c.startUtc), fetchFn: async () => new Response(b),
      ...(ml ? { edgeModels: { shortHorizon: weights, multiHorizon: weights } } : {}),
    });
    const s = f.bands.mid.snow24h;
    const h = f.bands.mid.hourly.slice(0, 24);
    // [low, middle, high, liquid mm, snow-to-liquid ratio, hourly snow total]
    return [s.p10Cm, s.p50Cm, s.p90Cm, +h.reduce((a, x) => a + x.precipMm, 0).toFixed(2), f.bands.mid.avgSlr24h, +h.reduce((a, x) => a + x.snowfallCm, 0).toFixed(2)] as unknown as [number, number, number];
  } catch { return null; }
}
/** Candidate blends: weights for the first day, by production model id. */
const CANDS: Record<string, Record<string, number>> = JSON.parse(process.env.CANDS ?? "{}");
async function withWeights<T>(w: Record<string, number> | null, fn: () => Promise<T>): Promise<T> {
  const saved = { ...HORIZON_MODEL_WEIGHTS.short };
  if (w) Object.assign(HORIZON_MODEL_WEIGHTS.short, w);
  try { return await fn(); } finally { Object.assign(HORIZON_MODEL_WEIGHTS.short, saved); }
}

const lines = gunzipSync(readFileSync(casesPath!)).toString().split("\n").filter(Boolean);
const out: string[] = [];
const t0 = Date.now();
for (let i = shardK; i < lines.length; i += shardN) {
  const c = JSON.parse(lines[i]!) as Case;
  const r: Record<string, unknown> = { id: c.id, group: c.group, state: c.state, date: c.date, obs: c.obs, pcpn: c.pcpn, elev: c.elev, lat: c.lat, lon: c.lon, ge: c.ge, has: Object.keys(c.m) };
  const m = c.m;
  if (m.hrrr || m.ifs || m.nbm) {
    const live = { [ID.ifs]: m.ifs, [ID.hrrr]: m.hrrr, [ID.nbm]: m.nbm, [ID.gfs]: m.hrrr };
    const real = { ...live, [ID.gfs]: m.gfs };
    r.live = await run(c, body(c, live), true);
    r.phys = await run(c, body(c, live), false);
    r.live4 = await run(c, body(c, real), true);
    r.phys4 = await run(c, body(c, real), false);
    for (const k of ["ifs", "hrrr", "nbm", "gfs"] as const)
      if (m[k]) r[`s_${k}`] = (await run(c, body(c, { [ID[k]]: m[k] }), false))?.[1] ?? null;
    for (const [name, w] of Object.entries(CANDS)) {
      r[`c_${name}`] = await withWeights(w, () => run(c, body(c, real), true));
      r[`cp_${name}`] = await withWeights(w, () => run(c, body(c, real), false));
    }
  }
  if (c.om) {
    r.om_live = await run(c, omBody(c), true);
    r.om_phys = await run(c, omBody(c), false);
    for (const k of ["ifs", "hrrr", "nbm"] as const) r[`so_${k}`] = (await run(c, omBody(c, ID[k]), false))?.[1] ?? null;
    // Open-Meteo ECMWF with archive HRRR, NBM and real GFS: the mix the development design uses.
    if (m.hrrr) {
      const ifsOm = {} as Block;
      for (const [k, f] of Object.entries(FIELD)) ifsOm[k as keyof Block] = c.om[`${f}_${ID.ifs}`] ?? [];
      if (ifsOm.p.some((v) => v !== null)) {
        const mix = { [ID.ifs]: ifsOm, [ID.hrrr]: m.hrrr, [ID.nbm]: m.nbm, [ID.gfs]: m.gfs };
        r.mix_live4 = await run(c, body(c, mix), true);
        r.mix_phys4 = await run(c, body(c, mix), false);
        r.s_ifsom = (await run(c, body(c, { [ID.ifs]: ifsOm }), false))?.[1] ?? null;
        for (const [name, w] of Object.entries(CANDS)) {
          r[`mc_${name}`] = await withWeights(w, () => run(c, body(c, mix), true));
          r[`mcp_${name}`] = await withWeights(w, () => run(c, body(c, mix), false));
        }
      }
    }
  }
  out.push(JSON.stringify(r));
  if (out.length % 500 === 0) console.error(shard, out.length, ((Date.now() - t0) / out.length).toFixed(0), "ms/case");
}
writeFileSync(outPath!, out.join("\n") + "\n");
console.error("done", shard, out.length);
