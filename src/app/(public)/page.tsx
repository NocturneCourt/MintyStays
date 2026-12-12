import Link from "next/link";
import { Snowflake } from "lucide-react";
import { getActiveCity } from "@/lib/cities/getActiveCity";
import { isAuthEnabled } from "@/lib/auth/featureFlag";
import { getPublicListings } from "@/lib/listings/getPublicListings";
import { buildFilterQuery, parseListingFilters } from "@/lib/listings/listingFilters";
import { MapExplorer } from "@/components/map/MapExplorer";
import { ThemeToggle } from "@/components/app/ThemeToggle";

type PublicPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function PublicPage({ searchParams }: PublicPageProps) {
  const params = await searchParams;
  const filters = parseListingFilters(params);
  const city = await getActiveCity();
  const listings = await getPublicListings(filters);
  const requestedId = Array.isArray(params.selected)
    ? params.selected[0]
    : params.selected;
  const selectedId = listings.find((listing) => listing.id === requestedId)?.id;
  const styleUrl =
    process.env.MAP_STYLE_URL ?? "https://tiles.openfreemap.org/styles/positron";
  const darkStyleUrl =
    process.env.MAP_STYLE_URL_DARK ??
    (process.env.MAP_STYLE_URL
      ? process.env.MAP_STYLE_URL
      : "https://tiles.openfreemap.org/styles/dark");

  return (
    <main id="main-content" className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <Snowflake size={20} />
          </span>
          <span>
            <strong>MintyStays</strong>
            <small>Actually cold stays / {city.name}</small>
          </span>
        </div>
        <div className="topbar-actions">
          <ThemeToggle />
          <Link className="topbar-link" href="/guest-signal">
            Formula
          </Link>
          {isAuthEnabled() ? (
            <Link className="topbar-link" href="/api/auth/signin">
              Sign in
            </Link>
          ) : null}
        </div>
      </header>
      <MapExplorer
        key={`${buildFilterQuery(filters)}:${selectedId ?? ""}`}
        city={city}
        listings={listings}
        filters={filters}
        initialSelectedId={selectedId}
        styleUrl={styleUrl}
        darkStyleUrl={darkStyleUrl}
      />
    </main>
  );
}
