import { z } from "zod";

export const SearchLocationResultSchema = z.object({
  slug: z.string().optional(),
  name: z.string(),
  region: z.string(),
  country: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  elevationM: z.number(),
  timezone: z.string(),
  isCurated: z.boolean(),
});
export type SearchLocationResult = z.infer<typeof SearchLocationResultSchema>;
