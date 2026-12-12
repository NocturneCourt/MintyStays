import type { MetadataRoute } from "next";
import { getPublicListings } from "@/lib/listings/getPublicListings";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const siteUrl = new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://mintystays.com")
    .origin;
  const listings = await getPublicListings({
    bounds: { minLat: -90, maxLat: 90, minLng: -180, maxLng: 180 },
  });

  return [
    { url: siteUrl, changeFrequency: "daily", priority: 1 },
    { url: `${siteUrl}/guest-signal`, changeFrequency: "monthly", priority: 0.7 },
    ...listings.map(({ id }) => ({ url: `${siteUrl}/listings/${id}` })),
  ];
}
