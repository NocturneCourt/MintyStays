import { isIP } from "node:net";
import { and, eq, gte, inArray } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import { validateContributionInvariant } from "@/db/invariants";
import { listings, reviewSignals, userContributions } from "@/db/schema";
import { publicListingCondition } from "@/lib/listings/publicVisibility";
import { recomputeListingSignals } from "@/lib/scoring/recomputeListingSignals";

export type ContributionVote = "confirm_cold" | "dispute_weak" | "broken";

export const MAX_DISPUTES_PER_LISTING_IP_PER_DAY = 3;

export type AnonymousContributionInput = {
  listingId: string;
  sessionId: string;
  vote: ContributionVote;
  comment?: string;
  clientIp?: string | null;
  now?: Date;
};

export type ContributionResult =
  | { status: "not_found" }
  | {
      status: "created" | "duplicate" | "rate_limited";
      /** Public visibility status after write. Disputes no longer auto-hide. */
      listingStatus: "active";
      reviewNeeded: boolean;
      guestSignal?: Awaited<ReturnType<typeof recomputeListingSignals>>;
    };

type AnonymousContributionOptions = {
  recomputeListingSignals?: typeof recomputeListingSignals;
};

export async function submitAnonymousContribution(
  db: DbClient,
  input: AnonymousContributionInput,
  options: AnonymousContributionOptions = {},
): Promise<ContributionResult> {
  validateContributionInvariant({
    contributorType: "anonymous",
    sessionId: input.sessionId,
    userId: null,
  });

  const now = input.now ?? new Date();
  const reviewNeeded = isDisputeVote(input.vote);

  const recompute = options.recomputeListingSignals ?? recomputeListingSignals;

  try {
    return await db.transaction(async (tx): Promise<ContributionResult> => {
      // Serialize reports for this listing before checking duplicates and limits.
      const [visible] = await tx
        .select({ id: listings.id })
        .from(listings)
        .where(and(eq(listings.id, input.listingId), publicListingCondition()))
        .for("update");

      if (!visible) return { status: "not_found" };

      const existing = await tx
        .select({ id: userContributions.id })
        .from(userContributions)
        .where(
          and(
            eq(userContributions.listingId, input.listingId),
            eq(userContributions.sessionId, input.sessionId),
          ),
        )
        .limit(1);

      if (existing.length) {
        return {
          status: "duplicate",
          listingStatus: "active",
          reviewNeeded,
        };
      }

      if (reviewNeeded && input.clientIp) {
        const limited = await isDisputeRateLimited(tx, {
          listingId: input.listingId,
          clientIp: input.clientIp,
          now,
        });

        if (limited) {
          return {
            status: "rate_limited",
            listingStatus: "active",
            reviewNeeded: true,
          };
        }
      }

      await tx.insert(userContributions).values({
        listingId: input.listingId,
        contributorType: "anonymous",
        sessionId: input.sessionId,
        clientIp: input.clientIp ?? null,
        vote: input.vote,
        comment: input.comment,
        createdAt: now,
      });

      await tx.insert(reviewSignals).values({
        listingId: input.listingId,
        source: "anonymous",
        rawExcerpt: contributionToExcerpt(input),
        coolingSentiment: contributionToSentiment(input.vote),
        acTypeHint: undefined,
        authoredAt: now,
        extractedAt: now,
      });

      // Disputes flag for editor review; listing stays public (active) until an editor acts.
      if (reviewNeeded) {
        await tx
          .update(listings)
          .set({
            reviewNeeded: true,
            updatedAt: now,
          })
          .where(eq(listings.id, input.listingId));
      }

      return {
        status: "created",
        listingStatus: "active",
        reviewNeeded,
        guestSignal: await recompute(tx, input.listingId, now),
      };
    });
  } catch (error) {
    // The preflight duplicate check is intentionally followed by a database
    // uniqueness guard so simultaneous submissions resolve as duplicates.
    if (isUniqueViolation(error)) {
      return {
        status: "duplicate",
        listingStatus: "active",
        reviewNeeded,
      };
    }
    throw error;
  }
}

export async function isDisputeRateLimited(
  db: Pick<DbClient, "select">,
  input: { listingId: string; clientIp: string; now?: Date },
) {
  const now = input.now ?? new Date();
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);

  const recentDisputes = await db
    .select({ id: userContributions.id })
    .from(userContributions)
    .where(
      and(
        eq(userContributions.listingId, input.listingId),
        eq(userContributions.clientIp, input.clientIp),
        inArray(userContributions.vote, ["dispute_weak", "broken"]),
        gte(userContributions.createdAt, dayAgo),
      ),
    );

  return recentDisputes.length >= MAX_DISPUTES_PER_LISTING_IP_PER_DAY;
}

export function isDisputeVote(vote: ContributionVote) {
  return vote === "dispute_weak" || vote === "broken";
}

export function contributionToSentiment(
  vote: ContributionVote,
): "positive" | "negative" {
  return vote === "confirm_cold" ? "positive" : "negative";
}

export function contributionToExcerpt(input: AnonymousContributionInput) {
  const label =
    input.vote === "confirm_cold"
      ? "Anonymous visitor confirmed cold AC."
      : input.vote === "dispute_weak"
        ? "Anonymous visitor disputed cooling strength."
        : "Anonymous visitor reported broken AC.";

  return input.comment?.trim() ? `${label} ${input.comment.trim()}` : label;
}

export function isUniqueViolation(error: unknown) {
  const seen = new Set<unknown>();
  let current = error;

  while (typeof current === "object" && current !== null && !seen.has(current)) {
    seen.add(current);
    if ("code" in current && current.code === "23505") return true;
    current = "cause" in current ? current.cause : null;
  }

  return false;
}

export function getClientIpFromHeaders(
  headers: Headers,
  options: { trustForwardedFor?: boolean } = {},
): string | null {
  const trustForwardedFor =
    options.trustForwardedFor ?? process.env.TRUSTED_PROXY_HEADERS === "true";

  if (!trustForwardedFor) return null;

  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp && isIP(realIp)) return realIp;

  const first = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return first && isIP(first) ? first : null;
}
