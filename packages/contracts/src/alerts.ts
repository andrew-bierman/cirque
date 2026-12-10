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

export const AlertsResponseSchema = z.object({
  resortSlug: z.string(),
  resortName: z.string(),
  alerts: z.array(WeatherAlertSchema),
  updatedAt: z.string(),
});
export type AlertsResponse = z.infer<typeof AlertsResponseSchema>;
