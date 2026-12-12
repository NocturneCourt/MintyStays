import { and, eq, gt, ne, or, sql } from "drizzle-orm";
import { cities, listings } from "@/db/schema";

export function publicListingCondition(cityId?: string) {
  return and(
    eq(listings.status, "active"),
    cityId
      ? eq(listings.cityId, cityId)
      : sql`${listings.cityId} IN (SELECT ${cities.id} FROM ${cities} WHERE ${cities.slug} = ${process.env.LAUNCH_CITY_SLUG ?? "lisbon"} AND ${cities.isActive} = true)`,
    or(
      sql`${listings.evidenceSummary} ~ '[^[:space:]]'`,
      gt(listings.reviewCountAnalyzed, 0),
      ne(listings.trustTier, "unverified"),
    ),
  );
}
