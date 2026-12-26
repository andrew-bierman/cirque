import { z } from "zod";

export const AlertSeveritySchema = z.enum(["extreme", "severe", "moderate", "minor", "unknown"]);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

export const WeatherAlertSchema = z.object({
  id: z.string(),
  event: z.string(),
  severity: AlertSeveritySchema,
  headline: z.string(),
  description: z.string(),
  startsAt: z.string(),
  expiresAt: z.string(),
  source: z.string(),
});
export type WeatherAlert = z.infer<typeof WeatherAlertSchema>;

/**
 * What an alerts answer knows. Only `current` with an empty list means "no alerts".
 * `unavailable`: the alert service could not be checked. `not_covered`: no service covers the resort.
 */
export const AlertsStatusSchema = z.enum(["current", "unavailable", "not_covered"]);
export type AlertsStatus = z.infer<typeof AlertsStatusSchema>;

export const AlertsResponseSchema = z.object({
  resortSlug: z.string(),
  resortName: z.string(),
  alerts: z.array(WeatherAlertSchema),
  /** When the alert service was last reached; the time of the answer if it never was. */
  updatedAt: z.string(),
  /** Absent from older API versions, which means unknown, not current. */
  status: AlertsStatusSchema.optional(),
});
export type AlertsResponse = z.infer<typeof AlertsResponseSchema>;
