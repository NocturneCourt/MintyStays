import { resolve } from "node:path";
import { sql } from "@/db/client";
import { ManualImportAdapter } from "@/lib/sources/ManualImportAdapter";
import { importListingsFromSource } from "@/lib/sources/importListings";

const citySlug = process.env.LAUNCH_CITY_SLUG ?? "lisbon";
const explicitSeedPath = process.argv.slice(2).find((arg) => arg !== "--");
const seedPath =
  explicitSeedPath ?? resolve(process.cwd(), "src/db/seed/minty-launch-city.json");
const isProduction =
  process.env.NODE_ENV === "production" ||
  process.env.RAILWAY_ENVIRONMENT_NAME === "production";
const requireNewCity = isProduction && !explicitSeedPath;

async function main() {
  try {
    const imported = await importListingsFromSource(
      new ManualImportAdapter(),
      { citySlug, path: seedPath },
      { requireNewCity },
    );

    if (requireNewCity && imported.length === 0) {
      console.log(`Skipped default seed for ${citySlug}: city already exists.`);
    } else {
      console.log(`Imported ${imported.length} listings for ${citySlug}`);
    }
  } finally {
    await sql.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
