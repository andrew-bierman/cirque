import { z } from "zod";

export const SearchLocationResultSchema = z.object({
  slug: z.string().optional(),
  name: z.string().min(1),
  region: z.string(),
  country: z.string(),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  elevationM: z.number().finite(),
  timezone: z.string().min(1),
  isCurated: z.boolean(),
});
export type SearchLocationResult = z.infer<typeof SearchLocationResultSchema>;
