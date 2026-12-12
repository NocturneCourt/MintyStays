import { NextResponse } from "next/server";
import { checkLaunchEnv } from "@/lib/config/env";

export async function GET() {
  const result = checkLaunchEnv();
  const envOk = result.errors.length === 0;
  const databaseConfigured = Boolean(result.env.DATABASE_URL);
  const database = await probeDatabase(result.env.DATABASE_URL);
  const ok = envOk && database.ok;
  const revision = process.env.RAILWAY_GIT_COMMIT_SHA;

  return NextResponse.json(
    {
      ok,
      revision: revision && /^[a-f0-9]{40}$/i.test(revision) ? revision : undefined,
      authEnabled: result.env.AUTH_ENABLED === "true",
      databaseConfigured,
      database,
      launchCitySlug: result.env.LAUNCH_CITY_SLUG,
      warnings: result.warnings,
      errors: [
        ...result.errors,
        ...(database.ok ? [] : [database.error ?? "Database probe failed"]),
      ],
    },
    {
      status: ok ? 200 : 503,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}

async function probeDatabase(databaseUrl: string | undefined): Promise<{
  ok: boolean;
  error?: string;
}> {
  if (!databaseUrl) {
    // Local seed mode is allowed when env check does not require DB.
    if (process.env.NODE_ENV === "production") {
      return { ok: false, error: "DATABASE_URL is required in production" };
    }
    return { ok: true, error: undefined };
  }

  try {
    const [{ db }, { listings }, { getActiveCity }] = await Promise.all([
      import("@/db/client"),
      import("@/db/schema"),
      import("@/lib/cities/getActiveCity"),
    ]);
    await getActiveCity();
    await db.select().from(listings).limit(0);
    return { ok: true };
  } catch (error) {
    console.error("Health database probe failed", error);
    // Keep connection strings, hostnames, and driver details out of a public
    // endpoint. The full error remains available in server logs.
    return { ok: false, error: "Database probe failed" };
  }
}
