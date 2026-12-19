import { z } from "zod";

export const TravelCorridorSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  roadway: z.string(),
});
export type TravelCorridor = z.infer<typeof TravelCorridorSchema>;
export type Corridor = TravelCorridor;

export const TravelCorridorsListResponseSchema = z.object({
  corridors: z.array(TravelCorridorSchema),
});
export type TravelCorridorsListResponse = z.infer<typeof TravelCorridorsListResponseSchema>;

export const TravelCorridorSourceSchema = z.object({
  url: z.string(),
  updatedAt: z.string().nullable(),
});
export type TravelCorridorSource = z.infer<typeof TravelCorridorSourceSchema>;

export const TravelCorridorObservationSchema = z.object({
  segment: z.string(),
  condition: z.string(),
  weather: z.string().nullable(),
  restriction: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type TravelCorridorObservation = z.infer<typeof TravelCorridorObservationSchema>;

export const TravelCorridorRoadStatusSchema = z.enum(["reported", "unknown"]);
export type TravelCorridorRoadStatus = z.infer<typeof TravelCorridorRoadStatusSchema>;

export const TravelCorridorRoadSchema = z.object({
  status: TravelCorridorRoadStatusSchema,
  observations: z.array(TravelCorridorObservationSchema),
  source: TravelCorridorSourceSchema,
  reason: z.string().optional(),
});
export type TravelCorridorRoad = z.infer<typeof TravelCorridorRoadSchema>;

export const TravelTractionStatusSchema = z.enum(["required", "not_required", "unknown"]);
export type TravelTractionStatus = z.infer<typeof TravelTractionStatusSchema>;

export const TravelPublishedOrderSchema = z.object({
  devicesRequired: z.boolean(),
  type: z.string(),
  direction: z.string().nullable(),
});
export type TravelPublishedOrder = z.infer<typeof TravelPublishedOrderSchema>;

export const TravelTractionScopeSchema = z.literal("sampled_checkpoints_only");
export type TravelTractionScope = z.infer<typeof TravelTractionScopeSchema>;

export const TravelTractionCheckpointSchema = z.object({
  id: z.string(),
  name: z.string(),
  direction: z.string(),
  milepost: z.number(),
  code: z.string(),
  updatedAt: z.string().nullable(),
  statusChangedAt: z.string().nullable(),
  fresh: z.boolean(),
});
export type TravelTractionCheckpoint = z.infer<typeof TravelTractionCheckpointSchema>;

export const TravelCorridorTractionSchema = z.object({
  status: TravelTractionStatusSchema,
  publishedOrder: TravelPublishedOrderSchema.nullable(),
  scope: TravelTractionScopeSchema.optional(),
  checkpoints: z.array(TravelTractionCheckpointSchema).optional(),
  source: TravelCorridorSourceSchema,
  reason: z.string().optional(),
});
export type TravelCorridorTraction = z.infer<typeof TravelCorridorTractionSchema>;

export const TravelClosureScopeSchema = z.enum(["both_directions", "directional", "unknown"]);
export type TravelClosureScope = z.infer<typeof TravelClosureScopeSchema>;

export const TravelClosureEventSchema = z.object({
  id: z.number().int(),
  scope: TravelClosureScopeSchema,
  direction: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type TravelClosureEvent = z.infer<typeof TravelClosureEventSchema>;

export const TravelClosureStatusSchema = z.enum(["closed", "directional", "unknown"]);
export type TravelClosureStatus = z.infer<typeof TravelClosureStatusSchema>;

export const TravelCorridorClosureSchema = z.object({
  status: TravelClosureStatusSchema,
  events: z.array(TravelClosureEventSchema),
  source: TravelCorridorSourceSchema,
  reason: z.string().optional(),
});
export type TravelCorridorClosure = z.infer<typeof TravelCorridorClosureSchema>;

export const TravelAlertsStatusSchema = z.enum(["reported", "unknown"]);
export type TravelAlertsStatus = z.infer<typeof TravelAlertsStatusSchema>;

export const TravelAlertItemSchema = z.object({
  id: z.number().int(),
  message: z.string(),
  updatedAt: z.string(),
});
export type TravelAlertItem = z.infer<typeof TravelAlertItemSchema>;

export const TravelCorridorAlertsSchema = z.object({
  status: TravelAlertsStatusSchema,
  items: z.array(TravelAlertItemSchema),
  source: TravelCorridorSourceSchema,
  reason: z.string().optional(),
});
export type TravelCorridorAlerts = z.infer<typeof TravelCorridorAlertsSchema>;

export const TravelCorridorResultSchema = z.object({
  corridor: TravelCorridorSchema,
  checkedAt: z.string(),
  road: TravelCorridorRoadSchema,
  traction: TravelCorridorTractionSchema,
  closure: TravelCorridorClosureSchema,
  alerts: TravelCorridorAlertsSchema,
});
export type TravelCorridorResult = z.infer<typeof TravelCorridorResultSchema>;

export const TravelResultSchema = TravelCorridorResultSchema;
export type TravelResult = TravelCorridorResult;
