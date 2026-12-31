/**
 * Stations outside the US where new snow is measured rather than derived from the change in total
 * depth: JMA AMeDAS (hourly depth increases, midnight to midnight), MeteoSwiss manual stations
 * (06 to 06 UTC) and GeoSphere Austria hand readings.
 */
import { getResortBySlug } from "@cirque/contracts";
import { type MeasuredStation, collectStationDays } from "./collect";
import type { PowderDayCase } from "./eval";

export const JMA = [
  { resort: "niseko", prec: 16, block: "47433", type: "s1", name: "Kutchan", latitude: 42.9, longitude: 140.757, elevationM: 176 },
  { resort: "niseko", prec: 31, block: "1079", type: "a1", name: "Sukayu", latitude: 40.648, longitude: 140.848, elevationM: 890 },
  { resort: "hakuba", prec: 48, block: "0396", type: "a1", name: "Hakuba", latitude: 36.698, longitude: 137.862, elevationM: 701 },
  { resort: "hakuba", prec: 48, block: "0393", type: "a1", name: "Nozawa Onsen", latitude: 36.912, longitude: 138.442, elevationM: 576 },
  { resort: "hakuba", prec: 54, block: "0544", type: "a1", name: "Yuzawa", latitude: 36.942, longitude: 138.81, elevationM: 340 },
] as const;

export const SWISS = [
  { resort: "zermatt", sid: "zer" },
  { resort: "verbier", sid: "mve" },
  { resort: "verbier", sid: "gri" },
  { resort: "verbier", sid: "ant" },
  { resort: "verbier", sid: "aro" },
  { resort: "verbier", sid: "dav" },
  { resort: "verbier", sid: "abo" },
] as const;

export const AUSTRIA = [11305, 17003, 17301, 14302] as const;

async function text(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${new URL(url).hostname} returned ${response.status}`);
  return new TextDecoder("utf-8").decode(await response.arrayBuffer());
}

const inRange = (date: string, start: string, end: string) => date >= start && date <= end;

async function jmaStation(
  station: (typeof JMA)[number],
  start: string,
  end: string,
): Promise<MeasuredStation> {
  const days: MeasuredStation["days"] = [];
  const month = new Date(`${start.slice(0, 7)}-01T00:00:00Z`);
  for (; month.toISOString().slice(0, 10) <= end; month.setUTCMonth(month.getUTCMonth() + 1)) {
    const [year, mm] = [month.getUTCFullYear(), month.getUTCMonth() + 1];
    const html = await text(
      `https://www.data.jma.go.jp/stats/etrn/view/daily_${station.type}.php?prec_no=${station.prec}&block_no=${station.block}&year=${year}&month=${mm}&day=&view=p1`,
    );
    for (const row of html.split("</tr>")) {
      const cells = [...row.matchAll(/<td[^>]*>(.*?)<\/td>/gs)].map((match) =>
        match[1]!.replace(/<[^>]*>/g, "").trim(),
      );
      const day = Number(cells[0]);
      if (!Number.isInteger(day) || cells.length < 8) continue;
      // Snowfall is followed by the deepest snowpack; the manned-station table ends with two more.
      const raw = cells[station.type === "a1" ? cells.length - 2 : cells.length - 4]!.replace(/\s*[)\]]$/, "");
      const observedCm = raw === "--" ? 0 : Number(raw);
      const date = `${year}-${String(mm).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (raw !== "" && Number.isFinite(observedCm) && inRange(date, start, end)) {
        days.push({ date, observedCm });
      }
    }
    await Bun.sleep(1_000);
  }
  return { ...station, days };
}

async function swissStation(sid: string, start: string, end: string): Promise<MeasuredStation> {
  const base = "https://data.geo.admin.ch/ch.meteoschweiz.ogd-nime";
  const rows = (await text(`${base}/${sid}/ogd-nime_${sid}_d_historical.csv`)).split(/\r?\n/);
  const meta = (await text(`${base}/ogd-nime_meta_stations.csv`)).split(/\r?\n/);
  const columns = meta[0]!.split(";");
  const info = meta.find((line) => line.startsWith(`${sid.toUpperCase()};`))!.split(";");
  const field = (name: string) => info[columns.indexOf(name)]!;
  const value = rows[0]!.split(";").indexOf("hns000d0");
  const days: MeasuredStation["days"] = [];
  for (const line of rows.slice(1)) {
    const cells = line.split(";");
    if (!cells[value]) continue;
    const [dd, mm, yyyy] = cells[1]!.slice(0, 10).split(".");
    const date = `${yyyy}-${mm}-${dd}`;
    if (inRange(date, start, end)) days.push({ date, observedCm: Number(cells[value]) });
  }
  return {
    name: field("station_name"),
    latitude: Number(field("station_coordinates_wgs84_lat")),
    longitude: Number(field("station_coordinates_wgs84_lon")),
    elevationM: Math.round(Number(field("station_height_masl"))),
    days,
  };
}

async function austrianStations(start: string, end: string): Promise<MeasuredStation[]> {
  const base = "https://dataset.api.hub.geosphere.at/v1/station/historical/klima-v2-1d";
  const meta = JSON.parse(await text(`${base}/metadata`)) as {
    stations: Array<{ id: number | string; name: string; lat: number; lon: number; altitude: number }>;
  };
  const data = JSON.parse(
    await text(`${base}?parameters=shneu_manu&start=${start}&end=${end}&station_ids=${AUSTRIA.join(",")}`),
  ) as {
    timestamps: string[];
    features: Array<{ properties: { station: number | string; parameters: { shneu_manu: { data: Array<number | null> } } } }>;
  };
  return data.features.map(({ properties }) => {
    const info = meta.stations.find((station) => Number(station.id) === Number(properties.station))!;
    const days: MeasuredStation["days"] = [];
    properties.parameters.shneu_manu.data.forEach((observed, index) => {
      // -1 marks a day without snow cover.
      if (observed !== null) days.push({ date: data.timestamps[index]!.slice(0, 10), observedCm: Math.max(0, observed) });
    });
    return { name: info.name, latitude: info.lat, longitude: info.lon, elevationM: Math.round(info.altitude), days };
  });
}

export async function collectGlobalDays(start: string, end: string): Promise<PowderDayCase[]> {
  const jobs: Array<[string, () => Promise<MeasuredStation>, number, number]> = [
    ...JMA.map((s) => [s.resort, () => jmaStation(s, start, end), 0, 1] as [string, () => Promise<MeasuredStation>, number, number]),
    ...SWISS.map((s) => [s.resort, () => swissStation(s.sid, start, end), 7, 1] as [string, () => Promise<MeasuredStation>, number, number]),
    ...(await austrianStations(start, end)).map((s) => ["st-anton", async () => s, 7, 0] as [string, () => Promise<MeasuredStation>, number, number]),
  ];
  const cases: PowderDayCase[] = [];
  for (const [slug, load, observedHour, dayOffset] of jobs) {
    const station = await load();
    if (station.days.length === 0) {
      console.error(`${station.name}: no readings ${start}..${end}`);
      continue;
    }
    const found = await collectStationDays(getResortBySlug(slug)!, station, observedHour, start, end, dayOffset);
    console.error(`${station.name}: ${station.days.length} readings, ${found.length} cases`);
    cases.push(...found);
    await Bun.sleep(3_000);
  }
  return cases;
}
