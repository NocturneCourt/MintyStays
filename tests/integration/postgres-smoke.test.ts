import { randomUUID } from "node:crypto";
import type { DbClient } from "@/db/client";
import { afterAll, describe, expect, it, vi } from "vitest";

const databaseConfigured = Boolean(process.env.DATABASE_URL);
let closeDatabase: (() => Promise<unknown>) | undefined;

describe.skipIf(!databaseConfigured)("PostgreSQL smoke path", () => {
  it("enforces public visibility on list and direct detail requests", async () => {
    const [
      { db, sql: postgresClient },
      { cities, listings },
      { eq },
      { getListingDetail },
      { getPublicListings },
    ] = await Promise.all([
      import("@/db/client"),
      import("@/db/schema"),
      import("drizzle-orm"),
      import("@/lib/listings/getListingDetail"),
      import("@/lib/listings/getPublicListings"),
    ]);
    closeDatabase = () => postgresClient.end({ timeout: 5 });
    const [launchCity] = await db
      .select()
      .from(cities)
      .where(eq(cities.slug, process.env.LAUNCH_CITY_SLUG ?? "lisbon"))
      .limit(1);
    expect(launchCity).toBeTruthy();
    const fixtureIds: string[] = [];
    const [otherCity] = await db
      .insert(cities)
      .values({
        slug: `visibility-${randomUUID()}`,
        name: "Hidden city",
        country: "Portugal",
        lat: launchCity.lat,
        lng: launchCity.lng,
        isActive: false,
      })
      .returning();
    try {
      const base = {
        cityId: launchCity.id,
        name: "Visibility fixture",
        type: "hotel" as const,
        lat: launchCity.lat,
        lng: launchCity.lng,
        source: "visibility-test",
      };
      const fixtures = await db
        .insert(listings)
        .values([
          { ...base, evidenceSummary: " \t \n " },
          { ...base, evidenceSummary: "", reviewCountAnalyzed: 1 },
          {
            ...base,
            evidenceSummary: "Cooling confirmed.",
            status: "disputed" as const,
          },
          { ...base, cityId: otherCity.id, evidenceSummary: "Cooling confirmed." },
        ])
        .returning();
      fixtureIds.push(...fixtures.map((listing) => listing.id));
      const visibleIds = (await getPublicListings()).map((listing) => listing.id);
      const { default: sitemap } = await import("@/app/sitemap");
      const paths = (await sitemap()).map(({ url }) => new URL(url).pathname);
      expect(paths).toContain(`/listings/${fixtures[1].id}`);
      expect(visibleIds).toContain(fixtures[1].id);
      for (const index of [0, 2, 3]) {
        expect(visibleIds).not.toContain(fixtures[index].id);
        expect(paths).not.toContain(`/listings/${fixtures[index].id}`);
        await expect(getListingDetail(fixtures[index].id)).resolves.toBeNull();
      }
      await expect(getListingDetail(fixtures[1].id)).resolves.toMatchObject({
        id: fixtures[1].id,
      });
      const { GET } = await import("@/app/api/health/route");
      expect((await GET()).status).toBe(200);
      try {
        vi.stubEnv("LAUNCH_CITY_SLUG", otherCity.slug);
        expect((await GET()).status).toBe(503);
        vi.stubEnv("LAUNCH_CITY_SLUG", randomUUID());
        expect((await GET()).status).toBe(503);
      } finally {
        vi.unstubAllEnvs();
      }
      await db
        .update(cities)
        .set({ isActive: true })
        .where(eq(cities.id, otherCity.id));
      await expect(getListingDetail(fixtures[3].id)).resolves.toBeNull();
    } finally {
      for (const id of fixtureIds) await db.delete(listings).where(eq(listings.id, id));
      await db.delete(cities).where(eq(cities.id, otherCity.id));
    }
  }, 30_000);

  it("uses the real database for health, listing, contribution, and rollback paths", async () => {
    const [
      { db, sql: postgresClient },
      { cities, listings, userContributions },
      { eq },
      { sql },
      { submitAnonymousContribution },
    ] = await Promise.all([
      import("@/db/client"),
      import("@/db/schema"),
      import("drizzle-orm"),
      import("drizzle-orm"),
      import("@/lib/contributions/contributionService"),
    ]);
    closeDatabase = () => postgresClient.end({ timeout: 5 });

    await db.execute(sql`select 1`);

    const citySlug = process.env.LAUNCH_CITY_SLUG ?? "lisbon";
    const [city] = await db
      .select({ id: cities.id })
      .from(cities)
      .where(eq(cities.slug, citySlug))
      .limit(1);
    if (!city) {
      throw new Error(`Smoke database has no launch city: ${citySlug}`);
    }

    const [listing] = await db
      .select({ id: listings.id })
      .from(listings)
      .where(eq(listings.cityId, city.id))
      .limit(1);
    if (!listing) {
      throw new Error(`Smoke database has no listing for city: ${citySlug}`);
    }

    const sessionId = `postgres-smoke-${randomUUID()}`;
    const rollback = new Error("ROLLBACK_POSTGRES_SMOKE");

    try {
      await db.transaction(async (tx) => {
        const result = await submitAnonymousContribution(tx as unknown as DbClient, {
          listingId: listing.id,
          sessionId,
          vote: "confirm_cold",
          comment: "Disposable PostgreSQL smoke contribution.",
          now: new Date("2026-07-01T12:00:00Z"),
        });

        expect(result.status).toBe("created");
        const [storedContribution] = await tx
          .select({ id: userContributions.id })
          .from(userContributions)
          .where(eq(userContributions.sessionId, sessionId))
          .limit(1);
        expect(storedContribution).toBeTruthy();

        throw rollback;
      });
    } catch (error) {
      expect(error).toBe(rollback);
    }

    const persistedRows = await db
      .select({ id: userContributions.id })
      .from(userContributions)
      .where(eq(userContributions.sessionId, sessionId));
    expect(persistedRows).toHaveLength(0);
  }, 30_000);
});

afterAll(async () => {
  await closeDatabase?.();
});
