import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import {
  coolingExtractionQuarantine,
  coolingExtractions,
  rawReviews,
  listings,
  reviewSignals,
} from "@/db/schema";
import {
  recomputeListingSignals,
  type SignalDatabase,
} from "@/lib/scoring/recomputeListingSignals";
import {
  createCoolingExtractor,
  mentionsCoolingVocabulary,
  type CoolingExtractor,
} from "./coolingExtractor";
import { getCoolingExtractionVersion } from "./version";
import { ClaudeJsonParseError, type CoolingExtraction } from "./parseClaudeJson";

type AcType = "split" | "central" | "portable" | "none";
type CoolingSentiment = "positive" | "negative" | "neutral";

export type RawExtractionReview = {
  id: string;
  listingId: string;
  rawExcerpt: string;
  authoredAt?: Date | null;
};

export type ExtractedScrapedSignal = {
  rawReviewId: string;
  listingId: string;
  source: "scraped";
  rawExcerpt: string;
  coolingSentiment: CoolingSentiment;
  acTypeHint?: AcType;
  authoredAt?: Date | null;
  extractedAt: Date;
};

export type StoredCoolingExtraction = {
  rawReviewId: string;
  extractionVersion: string;
  mentionsCooling: boolean;
  coolingSentiment: CoolingSentiment;
  acTypeHint?: AcType;
  confidence: string;
  model: string;
  extractedAt: Date;
};

export type ExtractionQuarantine = {
  listingId: string;
  rawReviewId: string;
  rawExcerpt: string;
  extractionVersion: string;
  rawOutput?: string;
  error: string;
};

export type ExtractionStore = {
  loadRawReviews(input: {
    listingIds?: string[];
    extractionVersion: string;
  }): Promise<RawExtractionReview[]>;
  saveExtraction(
    extraction: StoredCoolingExtraction,
    signal?: ExtractedScrapedSignal,
  ): Promise<void>;
  quarantineExtraction(quarantine: ExtractionQuarantine): Promise<void>;
  recomputeListing(
    listingId: string,
    now: Date,
    extractionVersion: string,
  ): Promise<Awaited<ReturnType<typeof recomputeListingSignals>>>;
  saveListing?(
    listingId: string,
    processed: ProcessedReview[],
    now: Date,
    extractionVersion: string,
  ): Promise<{
    processed: ProcessedReview[];
    guestSignal: Awaited<ReturnType<typeof recomputeListingSignals>>;
  }>;
};

export type RunExtractionInput = {
  db?: DbClient;
  store?: ExtractionStore;
  extractor?: CoolingExtractor;
  extractionVersion?: string;
  listingIds?: string[];
  now?: Date;
};

export type RunExtractionResult = {
  listingResults: Array<{
    listingId: string;
    insertedSignals: number;
    skippedNonCooling: number;
    quarantined: ExtractionQuarantine[];
    guestSignal: Awaited<ReturnType<typeof recomputeListingSignals>>;
  }>;
  insertedSignals: number;
  skippedNonCooling: number;
  quarantined: ExtractionQuarantine[];
};

type ProcessedReview =
  | {
      status: "inserted" | "skipped";
      extraction: StoredCoolingExtraction;
      signal?: ExtractedScrapedSignal;
      quarantine?: never;
    }
  | { status: "quarantined"; quarantine: ExtractionQuarantine };

const EXTRACTION_BATCH_SIZE = 8;

export async function runCoolingExtraction(
  input: RunExtractionInput = {},
): Promise<RunExtractionResult> {
  const now = input.now ?? new Date();
  const extractionVersion = input.extractionVersion ?? getCoolingExtractionVersion();
  const store =
    input.store ?? createDrizzleExtractionStore(input.db ?? (await loadDbClient()));
  const extractor = input.extractor ?? createCoolingExtractor();
  const rawReviewRows = await store.loadRawReviews({
    listingIds: input.listingIds,
    extractionVersion,
  });
  const grouped = groupReviewsByListing(rawReviewRows);
  const listingResults: RunExtractionResult["listingResults"] = [];

  for (const [listingId, reviews] of grouped) {
    const processed: ProcessedReview[] = [];

    for (const batch of batchesOf(reviews, EXTRACTION_BATCH_SIZE)) {
      processed.push(
        ...(await Promise.all(
          batch.map(async (review) => {
            const result = await processReview({
              review,
              extractor,
              extractionVersion,
              now,
            });
            if (!store.saveListing) {
              await persistReview(store, result);
            }
            return result;
          }),
        )),
      );
    }

    const committed = store.saveListing
      ? await store.saveListing(listingId, processed, now, extractionVersion)
      : {
          processed,
          guestSignal: await store.recomputeListing(listingId, now, extractionVersion),
        };
    const quarantined = committed.processed.flatMap((result) =>
      result.quarantine ? [result.quarantine] : [],
    );
    const insertedSignals = committed.processed.filter(
      (result) => result.status === "inserted",
    ).length;
    const skippedNonCooling = committed.processed.filter(
      (result) => result.status === "skipped",
    ).length;

    listingResults.push({
      listingId,
      insertedSignals,
      skippedNonCooling,
      quarantined,
      guestSignal: committed.guestSignal,
    });
  }

  return {
    listingResults,
    insertedSignals: listingResults.reduce(
      (total, result) => total + result.insertedSignals,
      0,
    ),
    skippedNonCooling: listingResults.reduce(
      (total, result) => total + result.skippedNonCooling,
      0,
    ),
    quarantined: listingResults.flatMap((result) => result.quarantined),
  };
}

export function createDrizzleExtractionStore(db: DbClient): ExtractionStore {
  return {
    async loadRawReviews({ listingIds, extractionVersion }) {
      if (listingIds?.length === 0) return [];

      return db
        .select({
          id: rawReviews.id,
          listingId: rawReviews.listingId,
          rawExcerpt: rawReviews.rawText,
          authoredAt: rawReviews.authoredAt,
        })
        .from(rawReviews)
        .leftJoin(
          coolingExtractions,
          and(
            eq(coolingExtractions.rawReviewId, rawReviews.id),
            eq(coolingExtractions.extractionVersion, extractionVersion),
          ),
        )
        .where(
          and(
            isNull(coolingExtractions.rawReviewId),
            listingIds ? inArray(rawReviews.listingId, listingIds) : undefined,
          ),
        );
    },
    async saveExtraction(extraction, signal) {
      await db.transaction((tx) => saveExtraction(tx, extraction, signal));
    },
    async quarantineExtraction(quarantine) {
      await saveQuarantine(db, quarantine);
    },
    async recomputeListing(listingId, now, extractionVersion) {
      return recomputeListingSignals(db, listingId, now, extractionVersion);
    },
    async saveListing(listingId, processed, now, extractionVersion) {
      return saveListing(db, listingId, processed, now, extractionVersion);
    },
  };
}

async function saveListing(
  db: DbClient,
  listingId: string,
  processed: ProcessedReview[],
  now: Date,
  extractionVersion: string,
) {
  return db.transaction(async (tx) => {
    const [listing] = await tx
      .select({ id: listings.id })
      .from(listings)
      .where(eq(listings.id, listingId))
      .for("update");
    if (!listing) {
      throw new Error(`Listing not found for extraction: ${listingId}`);
    }

    const persisted: ProcessedReview[] = [];
    for (const result of processed) {
      const saved =
        result.status === "quarantined"
          ? await saveQuarantine(tx, result.quarantine)
          : await saveExtraction(tx, result.extraction, result.signal);
      if (saved) persisted.push(result);
    }
    const guestSignal = await recomputeListingSignals(
      tx,
      listingId,
      now,
      extractionVersion,
    );
    return { processed: persisted, guestSignal };
  });
}

async function saveExtraction(
  db: SignalDatabase,
  extraction: StoredCoolingExtraction,
  signal?: ExtractedScrapedSignal,
) {
  const inserted = await db
    .insert(coolingExtractions)
    .values(extraction)
    .onConflictDoNothing()
    .returning({ id: coolingExtractions.rawReviewId });
  if (!inserted.length) return false;

  await db
    .delete(coolingExtractionQuarantine)
    .where(
      and(
        eq(coolingExtractionQuarantine.rawReviewId, extraction.rawReviewId),
        eq(coolingExtractionQuarantine.extractionVersion, extraction.extractionVersion),
      ),
    );

  if (signal) {
    await db
      .insert(reviewSignals)
      .values(signal)
      .onConflictDoUpdate({
        target: reviewSignals.rawReviewId,
        set: {
          rawExcerpt: signal.rawExcerpt,
          coolingSentiment: signal.coolingSentiment,
          acTypeHint: signal.acTypeHint ?? null,
          authoredAt: signal.authoredAt,
          extractedAt: signal.extractedAt,
        },
      });
  } else {
    await db
      .delete(reviewSignals)
      .where(eq(reviewSignals.rawReviewId, extraction.rawReviewId));
  }
  return true;
}

async function saveQuarantine(db: SignalDatabase, quarantine: ExtractionQuarantine) {
  const cached = await db
    .select({ id: coolingExtractions.rawReviewId })
    .from(coolingExtractions)
    .where(
      and(
        eq(coolingExtractions.rawReviewId, quarantine.rawReviewId),
        eq(coolingExtractions.extractionVersion, quarantine.extractionVersion),
      ),
    )
    .limit(1);
  if (cached.length) return false;

  await db
    .insert(coolingExtractionQuarantine)
    .values({
      rawReviewId: quarantine.rawReviewId,
      extractionVersion: quarantine.extractionVersion,
      rawOutput: quarantine.rawOutput,
      error: quarantine.error,
    })
    .onConflictDoUpdate({
      target: [
        coolingExtractionQuarantine.rawReviewId,
        coolingExtractionQuarantine.extractionVersion,
      ],
      set: {
        rawOutput: quarantine.rawOutput,
        error: quarantine.error,
        createdAt: new Date(),
      },
    });
  return true;
}

async function persistReview(
  store: Pick<ExtractionStore, "saveExtraction" | "quarantineExtraction">,
  result: ProcessedReview,
) {
  if (result.status === "quarantined") {
    await store.quarantineExtraction(result.quarantine);
  } else {
    await store.saveExtraction(result.extraction, result.signal);
  }
}

async function processReview({
  review,
  extractor,
  extractionVersion,
  now,
}: {
  review: RawExtractionReview;
  extractor: CoolingExtractor;
  extractionVersion: string;
  now: Date;
}): Promise<ProcessedReview> {
  try {
    const extracted = mentionsCoolingVocabulary(review.rawExcerpt)
      ? await extractor.extract(review.rawExcerpt)
      : nonCoolingPrefilterResult();
    const extraction = toStoredExtraction(
      review,
      extracted,
      extractionVersion,
      mentionsCoolingVocabulary(review.rawExcerpt)
        ? (extractor.model ?? "custom-extractor")
        : "keyword-prefilter",
      now,
    );
    const signal = extracted.mentions_cooling
      ? toReviewSignal(review, extracted, now)
      : undefined;

    return { status: signal ? "inserted" : "skipped", extraction, signal };
  } catch (error) {
    const quarantine = toQuarantine(review, extractionVersion, error);
    return { status: "quarantined", quarantine };
  }
}

function groupReviewsByListing(reviews: RawExtractionReview[]) {
  const grouped = new Map<string, RawExtractionReview[]>();

  for (const review of reviews) {
    const listingReviews = grouped.get(review.listingId) ?? [];
    listingReviews.push(review);
    grouped.set(review.listingId, listingReviews);
  }

  return grouped;
}

function toStoredExtraction(
  review: RawExtractionReview,
  extracted: CoolingExtraction,
  extractionVersion: string,
  model: string,
  now: Date,
): StoredCoolingExtraction {
  return {
    rawReviewId: review.id,
    extractionVersion,
    mentionsCooling: extracted.mentions_cooling,
    coolingSentiment: extracted.sentiment,
    acTypeHint: extracted.ac_type_hint ?? undefined,
    confidence: extracted.confidence.toFixed(3),
    model,
    extractedAt: now,
  };
}

function toReviewSignal(
  review: RawExtractionReview,
  extracted: CoolingExtraction,
  now: Date,
): ExtractedScrapedSignal {
  return {
    rawReviewId: review.id,
    listingId: review.listingId,
    source: "scraped",
    rawExcerpt: review.rawExcerpt,
    coolingSentiment: extracted.sentiment,
    acTypeHint: extracted.ac_type_hint ?? undefined,
    authoredAt: review.authoredAt ?? null,
    extractedAt: now,
  };
}

function nonCoolingPrefilterResult(): CoolingExtraction {
  return {
    mentions_cooling: false,
    sentiment: "neutral",
    ac_type_hint: null,
    confidence: 1,
  };
}

function toQuarantine(
  review: RawExtractionReview,
  extractionVersion: string,
  error: unknown,
): ExtractionQuarantine {
  return {
    listingId: review.listingId,
    rawReviewId: review.id,
    rawExcerpt: review.rawExcerpt,
    extractionVersion,
    rawOutput: error instanceof ClaudeJsonParseError ? error.rawOutput : undefined,
    error: error instanceof Error ? error.message : "Unknown extraction error",
  };
}

function batchesOf<T>(items: T[], size: number) {
  const batches: T[][] = [];

  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }

  return batches;
}

async function loadDbClient() {
  const { db } = await import("@/db/client");

  return db;
}
