import type { MetadataRoute } from "next";
import { connection } from "next/server";

import { storeUrl } from "@/lib/store/base-url";
import { listPublicSitemap } from "@/modules/catalog/catalog.service";

/** The shop's pages for search engines (the shop app only: the admin app's door refuses this address). */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const { products, categories } = await listPublicSitemap();
  return [
    { url: storeUrl("/"), changeFrequency: "daily", priority: 1 },
    { url: storeUrl("/sarees"), changeFrequency: "daily", priority: 0.9 },
    ...categories.map((slug) => ({
      url: storeUrl(`/category/${slug}`),
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
    ...products.map((slug) => ({
      url: storeUrl(`/sarees/${slug}`),
      changeFrequency: "weekly" as const,
      priority: 0.7,
    })),
    ...["/shipping", "/returns", "/contact", "/privacy", "/terms"].map((path) => ({
      url: storeUrl(path),
      changeFrequency: "monthly" as const,
      priority: 0.3,
    })),
  ];
}
