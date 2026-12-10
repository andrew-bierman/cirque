import { z } from "zod";

export const ElevationBandKeySchema = z.enum(["base", "mid", "summit"]);
export type ElevationBandKey = z.infer<typeof ElevationBandKeySchema>;

export const ElevationBandSchema = z.object({
  key: ElevationBandKeySchema,
  label: z.string(),
  elevationM: z.number(),
  elevationFt: z.number(),
  aspectDeg: z.number().min(0).max(360).optional(),
  slopeDeg: z.number().min(0).max(90).optional(),
});
export type ElevationBand = z.infer<typeof ElevationBandSchema>;

export const StationRefSchema = z.object({
  network: z.enum(["SNOTEL", "MESOWEST", "GHCN", "SLF", "OTHER"]),
  stationId: z.string(),
  name: z.string(),
  elevationM: z.number(),
  latitude: z.number(),
  longitude: z.number(),
});
export type StationRef = z.infer<typeof StationRefSchema>;

export const ResortSchema = z.object({
  slug: z.string(),
  name: z.string(),
  region: z.string(),
  country: z.string(),
  timezone: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  primaryAspect: z.string(),
  featured: z.boolean().default(false),
  bands: z.object({
    base: ElevationBandSchema,
    mid: ElevationBandSchema,
    summit: ElevationBandSchema,
  }),
  stations: z.array(StationRefSchema),
  nwsGridId: z.string().optional(),
});
export type Resort = z.infer<typeof ResortSchema>;
