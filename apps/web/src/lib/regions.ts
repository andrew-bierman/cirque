export type ContinentKey =
  | "north-america"
  | "europe"
  | "japan"
  | "southern-hemisphere";

export const CONTINENT_OPTIONS: ReadonlyArray<{
  key: ContinentKey;
  label: string;
}> = [
  { key: "north-america", label: "North America" },
  { key: "europe", label: "Europe" },
  { key: "japan", label: "Japan" },
  { key: "southern-hemisphere", label: "S. Hemisphere" },
];

const EUROPEAN_COUNTRIES = new Set([
  "FR",
  "AT",
  "CH",
  "IT",
  "SE",
  "NO",
  "ES",
  "AD",
  "DE",
]);

const SOUTHERN_HEMISPHERE_COUNTRIES = new Set(["CL", "AR", "NZ", "AU"]);

/** Maps a resort's country and latitude to one of the four global ski regions. */
export function getContinentForResort(resort: {
  country: string;
  latitude?: number;
}): ContinentKey {
  if (resort.country === "US" || resort.country === "CA") {
    return "north-america";
  }
  if (EUROPEAN_COUNTRIES.has(resort.country)) {
    return "europe";
  }
  if (resort.country === "JP") {
    return "japan";
  }
  if (
    SOUTHERN_HEMISPHERE_COUNTRIES.has(resort.country) ||
    (resort.latitude !== undefined && resort.latitude < 0)
  ) {
    return "southern-hemisphere";
  }
  return "north-america";
}
