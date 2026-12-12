import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import type { DbClient } from "@/db/client";
import { cities, listings, rawReviews, reviewSignals } from "@/db/schema";
import type {
  ListingSourceAdapter,
  SeedListing,
} from "@/lib/sources/ListingSourceAdapter";
import { importListingsFromSource } from "@/lib/sources/importListings";

describe.skipIf(!process.env.DATABASE_URL)("PostgreSQL import integrity", () => {
  let db: DbClient;
  let closeDatabase: () => Promise<unknown>;
  let citySlug: string;
  let seed: SeedListing;
  let adapter: ListingSourceAdapter;

  beforeAll(async () => {
    const client = await import("@/db/client");
    db = client.db;
    closeDatabase = () => client.sql.end({ timeout: 5 });
  });
  beforeEach(() => {
    citySlug = `import-integrity-${randomUUID()}`;
    seed = {
      citySlug,
      city: { name: "Import fixture", country: "PT", lat: 38.7, lng: -9.1 },
      name: "Import fixture",
      type: "hotel",
      lat: 38.7,
      lng: -9.1,
      source: "manual",
      sourceUrl: "https://www.booking.com/hotel/pt/import-fixture.html",
      evidenceSummary: "Room AC cools effectively.",
      evidenceSource: { observedAt: "2026-12-01", paraphrased: true },
      reviewExcerpts: [
        { text: "Room AC cools effectively.", authoredAt: "2024-02-29" },
      ],
    };
    adapter = {
      sourceName: "manual",
      async importCity() {
        return [seed];
      },
    };
  });
  afterEach(async () => {
    await db.delete(cities).where(eq(cities.slug, citySlug));
  });
  afterAll(async () => {
    await closeDatabase?.();
  });

  it("skips an existing inactive city successfully without changing its data", async () => {
    const [existing] = await db
      .insert(cities)
      .values({
        slug: citySlug,
        name: "Keep existing city",
        country: "PT",
        lat: 38,
        lng: -9,
        isActive: false,
      })
      .returning();

    await expect(
      importListingsFromSource(
        adapter,
        { citySlug },
        {
          db: db as never,
          requireNewCity: true,
        },
      ),
    ).resolves.toEqual([]);

    expect(await db.select().from(cities).where(eq(cities.id, existing.id))).toEqual([
      existing,
    ]);
    expect(
      await db.select().from(listings).where(eq(listings.cityId, existing.id)),
    ).toHaveLength(0);
  });

  it("imports once and skips the other concurrent default bootstrap successfully", async () => {
    const outcomes = await Promise.all([
      importListingsFromSource(
        adapter,
        { citySlug },
        { db: db as never, requireNewCity: true },
      ),
      importListingsFromSource(
        adapter,
        { citySlug },
        { db: db as never, requireNewCity: true },
      ),
    ]);
    expect(outcomes.map((outcome) => outcome.length).sort()).toEqual([0, 1]);
    const [city] = await db.select().from(cities).where(eq(cities.slug, citySlug));
    expect(
      await db.select().from(listings).where(eq(listings.cityId, city.id)),
    ).toHaveLength(1);
  });

  it("allows explicit updates and keeps listing and review natural keys idempotent", async () => {
    const first = await importListingsFromSource(
      adapter,
      { citySlug },
      {
        db: db as never,
        requireNewCity: true,
      },
    );
    seed.name = "Reviewed update";
    const second = await importListingsFromSource(
      adapter,
      { citySlug },
      { db: db as never },
    );
    expect(second[0].id).toBe(first[0].id);
    expect(second[0].name).toBe("Reviewed update");
    const [city] = await db.select().from(cities).where(eq(cities.slug, citySlug));
    expect(
      await db.select().from(listings).where(eq(listings.cityId, city.id)),
    ).toHaveLength(1);
    const reviews = await db
      .select()
      .from(rawReviews)
      .where(eq(rawReviews.listingId, first[0].id));
    expect(reviews).toHaveLength(1);
    expect(reviews[0].authoredAt?.toISOString()).toBe("2024-02-29T12:00:00.000Z");
    expect(
      await db
        .select()
        .from(reviewSignals)
        .where(eq(reviewSignals.listingId, first[0].id)),
    ).toHaveLength(1);
  });

  it("rolls back a new city and its imported rows if recomputation fails", async () => {
    await expect(
      importListingsFromSource(
        adapter,
        { citySlug },
        {
          db: db as never,
          requireNewCity: true,
          recomputeListingSignals: async () => {
            throw new Error("Fixture recomputation failure");
          },
        },
      ),
    ).rejects.toThrow("Fixture recomputation failure");
    expect(
      await db.select().from(cities).where(eq(cities.slug, citySlug)),
    ).toHaveLength(0);
  });
});
