import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { DbClient } from "@/db/client";
import {
  cities,
  coolingExtractionQuarantine,
  coolingExtractions,
  listings,
  rawReviews,
  reviewSignals,
} from "@/db/schema";
import type { CoolingExtractor } from "@/lib/extraction/coolingExtractor";
import { hashReviewContent } from "@/lib/extraction/contentHash";
import { ClaudeJsonParseError } from "@/lib/extraction/parseClaudeJson";
import {
  createDrizzleExtractionStore,
  runCoolingExtraction,
} from "@/lib/extraction/runExtraction";
import * as scoring from "@/lib/scoring/recomputeListingSignals";

describe.skipIf(!process.env.DATABASE_URL)("PostgreSQL cooling extraction", () => {
  let db: DbClient;
  let closeDatabase: () => Promise<unknown>;
  let cityId: string;
  let listingId: string;
  const now = new Date("2026-07-01T12:00:00Z");
  const extractionVersion = "postgres-extraction-v1";
  const positive = {
    mentions_cooling: true,
    sentiment: "positive" as const,
    ac_type_hint: "split" as const,
    confidence: 0.9,
  };

  beforeAll(async () => {
    const client = await import("@/db/client");
    db = client.db;
    closeDatabase = () => client.sql.end({ timeout: 5 });
  });

  beforeEach(async () => {
    const [city] = await db
      .insert(cities)
      .values({
        slug: `extraction-${randomUUID()}`,
        name: "Extraction fixture",
        country: "PT",
        lat: 38.7,
        lng: -9.1,
      })
      .returning();
    cityId = city.id;
    const [listing] = await db
      .insert(listings)
      .values({
        cityId,
        name: "Extraction fixture",
        type: "hotel",
        lat: 38.7,
        lng: -9.1,
        source: "manual",
      })
      .returning();
    listingId = listing.id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (cityId) await db.delete(cities).where(eq(cities.id, cityId));
  });

  afterAll(async () => {
    await closeDatabase?.();
  });

  async function addReviews(texts: string[], targetListingId = listingId) {
    return db
      .insert(rawReviews)
      .values(
        texts.map((rawText) => ({
          listingId: targetListingId,
          source: "scraped" as const,
          contentHash: hashReviewContent(rawText),
          rawText,
          authoredAt: now,
        })),
      )
      .returning();
  }

  async function rowsForListing() {
    return {
      cache: await db
        .select()
        .from(coolingExtractions)
        .innerJoin(rawReviews, eq(rawReviews.id, coolingExtractions.rawReviewId))
        .where(eq(rawReviews.listingId, listingId)),
      signals: await db
        .select()
        .from(reviewSignals)
        .where(eq(reviewSignals.listingId, listingId)),
      quarantine: await db
        .select()
        .from(coolingExtractionQuarantine)
        .innerJoin(
          rawReviews,
          eq(rawReviews.id, coolingExtractionQuarantine.rawReviewId),
        )
        .where(eq(rawReviews.listingId, listingId)),
      listing: (await db.select().from(listings).where(eq(listings.id, listingId)))[0],
    };
  }

  it.each([false, true])(
    "rolls back the whole listing and lets a caller retry with an explicit store: %s",
    async (explicitStore) => {
      await addReviews([
        "Strong AC in room one.",
        "Strong AC in room two.",
        "Strong AC in room three.",
        "Breakfast was excellent.",
        "Malformed AC output.",
      ]);
      const extractor: CoolingExtractor = {
        extract: vi.fn(async (text) => {
          if (text.startsWith("Malformed")) {
            throw new ClaudeJsonParseError("Invalid output", "not JSON");
          }
          return positive;
        }),
      };
      vi.spyOn(scoring, "recomputeListingSignals").mockImplementationOnce(
        async (tx) => {
          await tx.execute(sql`select 1 / 0`);
          throw new Error("Expected PostgreSQL division by zero");
        },
      );
      const input = {
        ...(explicitStore ? { store: createDrizzleExtractionStore(db) } : { db }),
        extractor,
        listingIds: [listingId],
        extractionVersion,
        now,
      };

      await expect(runCoolingExtraction(input)).rejects.toThrow();
      expect(await rowsForListing()).toMatchObject({
        cache: [],
        signals: [],
        quarantine: [],
        listing: { reviewCountAnalyzed: 0, guestSignalScore: null },
      });

      const retry = await runCoolingExtraction(input);
      expect(retry).toMatchObject({ insertedSignals: 3, skippedNonCooling: 1 });
      expect(retry.quarantined).toHaveLength(1);
      expect(extractor.extract).toHaveBeenCalledTimes(8);
      const stored = await rowsForListing();
      expect(stored.cache).toHaveLength(4);
      expect(stored.signals).toHaveLength(3);
      expect(stored.quarantine).toHaveLength(1);
      expect(stored.listing).toMatchObject({
        reviewCountAnalyzed: 3,
        guestSignalStatus: "scored",
        guestSignalScore: retry.listingResults[0].guestSignal.score,
      });
    },
  );

  it.each(["cooling", "non-cooling", "malformed"] as const)(
    "preserves the cached winner and counts only committed outcomes for a concurrent %s result",
    async (classification) => {
      await addReviews(["The AC cooled the room."]);
      let release!: () => void;
      let started!: () => void;
      const waiting = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reachedExtractor = new Promise<void>((resolve) => {
        started = resolve;
      });
      const input = { db, listingIds: [listingId], extractionVersion, now };
      const loser = runCoolingExtraction({
        ...input,
        extractor: {
          async extract() {
            started();
            await waiting;
            if (classification === "malformed") {
              throw new ClaudeJsonParseError("Invalid output", "not JSON");
            }
            return {
              ...positive,
              mentions_cooling: classification === "cooling",
              sentiment: "negative",
              ac_type_hint: null,
            };
          },
        },
      });
      try {
        await reachedExtractor;
        const winner = await runCoolingExtraction({
          ...input,
          extractor: {
            async extract() {
              return positive;
            },
          },
        });
        expect(winner).toMatchObject({
          insertedSignals: 1,
          skippedNonCooling: 0,
          quarantined: [],
        });
      } finally {
        release();
        await loser;
      }
      const loserResult = await loser;
      expect(loserResult).toMatchObject({
        insertedSignals: 0,
        skippedNonCooling: 0,
        quarantined: [],
        listingResults: [{ insertedSignals: 0, skippedNonCooling: 0, quarantined: [] }],
      });
      const stored = await rowsForListing();
      expect(stored.cache).toHaveLength(1);
      expect(stored.cache[0].cooling_extractions).toMatchObject({
        mentionsCooling: true,
        coolingSentiment: "positive",
        acTypeHint: "split",
      });
      expect(stored.signals).toHaveLength(1);
      expect(stored.quarantine).toEqual([]);
      expect(stored.signals[0]).toMatchObject({
        coolingSentiment: "positive",
        acTypeHint: "split",
      });
      expect(stored.listing.reviewCountAnalyzed).toBe(1);
    },
  );

  it("filters cached rows and requested listings while retaining separate evidence versions", async () => {
    const [review] = await addReviews(["The AC was excellent."]);
    const store = createDrizzleExtractionStore(db);
    const input = { db, listingIds: [listingId], extractionVersion, now };
    await runCoolingExtraction({
      ...input,
      extractor: {
        async extract() {
          return positive;
        },
      },
    });
    const otherListingId = randomUUID();
    expect(await store.loadRawReviews({ listingIds: [], extractionVersion })).toEqual(
      [],
    );
    expect(
      await store.loadRawReviews({ listingIds: [otherListingId], extractionVersion }),
    ).toEqual([]);
    expect(
      await store.loadRawReviews({ listingIds: [listingId], extractionVersion }),
    ).toEqual([]);
    const nextVersion = `${extractionVersion}-next`;
    expect(
      await store.loadRawReviews({
        listingIds: [listingId],
        extractionVersion: nextVersion,
      }),
    ).toMatchObject([{ id: review.id }]);

    await runCoolingExtraction({
      ...input,
      extractionVersion: nextVersion,
      extractor: {
        async extract() {
          return { ...positive, mentions_cooling: false };
        },
      },
    });
    const stored = await rowsForListing();
    expect(stored.cache).toHaveLength(2);
    expect(stored.signals).toEqual([]);
    expect(stored.listing.reviewCountAnalyzed).toBe(0);
    expect(
      (await scoring.recomputeListingSignals(db, listingId, now, extractionVersion))
        .coolingMentionCount,
    ).toBe(1);
    expect(
      (await scoring.recomputeListingSignals(db, listingId, now, nextVersion))
        .coolingMentionCount,
    ).toBe(0);
  });
});
