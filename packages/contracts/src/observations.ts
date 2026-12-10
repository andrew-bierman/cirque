import { z } from "zod";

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
});
export type SnotelObservation = z.infer<typeof SnotelObservationSchema>;

export const ObservationsResponseSchema = z.object({
  resortSlug: z.string(),
  resortName: z.string(),
  stations: z.array(SnotelObservationSchema),
  updatedAt: z.string(),
});
export type ObservationsResponse = z.infer<typeof ObservationsResponseSchema>;
