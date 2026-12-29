import { z } from "zod";

export const StationReadingFieldSchema = z.enum(["sweMm", "snow24hCm", "snow72hCm", "tempC"]);
export type StationReadingField = z.infer<typeof StationReadingFieldSchema>;

export const SnotelObservationSchema = z.object({
  stationId: z.string(),
  stationName: z.string(),
  network: z.string(),
  elevationM: z.number(),
  observedAt: z.string(),
  snowDepthCm: z.number().min(0),
  sweMm: z.number().min(0),
  snow24hCm: z.number().min(0),
  snow72hCm: z.number().min(0),
  tempC: z.number(),
  densityPct: z.number().min(0).max(100).optional(),
  /**
   * Fields the station did not report. Each still holds a placeholder number, because installed
   * apps cannot decode null, so readers must check this list before showing a value.
   */
  missing: z.array(StationReadingFieldSchema).optional(),
});
export type SnotelObservation = z.infer<typeof SnotelObservationSchema>;

export const UnavailableStationSchema = z.object({
  stationId: z.string(),
  stationName: z.string(),
});
export type UnavailableStation = z.infer<typeof UnavailableStationSchema>;

export const ObservationsResponseSchema = z.object({
  resortSlug: z.string(),
  resortName: z.string(),
  stations: z.array(SnotelObservationSchema),
  updatedAt: z.string(),
  /** Stations with no snow depth reading in the last 24 hours. */
  unavailableStations: z.array(UnavailableStationSchema).optional(),
});
export type ObservationsResponse = z.infer<typeof ObservationsResponseSchema>;
