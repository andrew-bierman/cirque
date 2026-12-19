import { getResortBySlug } from "@cirque/contracts";

export function isKnownForecastRouteSlug(slug: string): boolean {
  return slug === "point" || Boolean(getResortBySlug(slug));
}

export function isKnownMapRouteSlug(slug: string): boolean {
  return Boolean(getResortBySlug(slug));
}
