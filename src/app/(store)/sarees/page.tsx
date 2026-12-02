import type { Metadata } from "next";
import { connection } from "next/server";

import { ListingView } from "@/components/store/listing/listing-view";
import { hasFilters, listingQuery, readListingState } from "@/lib/store/listing";
import { getPublicFilters, listPublicCategories, listPublicProducts } from "@/modules/catalog/catalog.service";

export async function generateMetadata({ searchParams }: PageProps<"/sarees">): Promise<Metadata> {
  const state = readListingState(await searchParams);
  const filtered = hasFilters(state) || (state.page ?? 1) > 1 || Boolean(state.sort);
  return {
    title: state.q ? `Search: ${state.q}` : state.featured ? "The heirloom edit" : "All sarees",
    description: "Browse every saree in the shop: filter by fabric, colour, saree type, occasion and price.",
    alternates: { canonical: "/sarees" },
    // Filtered and sorted copies of the list stay out of search results (the plain list is enough).
    robots: filtered ? { index: false, follow: true } : undefined,
  };
}

/** Every saree on sale (and search results: `?q=`), with filters. */
export default async function SareesPage({ searchParams }: PageProps<"/sarees">) {
  await connection();
  const state = readListingState(await searchParams);
  const [result, filters, categories] = await Promise.all([
    listPublicProducts(listingQuery(state)),
    getPublicFilters({}),
    listPublicCategories(),
  ]);
  const title = state.q ? `“${state.q}”` : state.featured ? "The heirloom edit" : "All sarees";
  const description = state.q
    ? null
    : state.featured
      ? "Our finest pieces: handwoven Kanjivarams, Banarasis and bridal silks, chosen one at a time."
      : "Silks, cottons, linens and handlooms from India's weaving towns: every saree in the shop.";
  return (
    <ListingView
      title={title}
      eyebrowText={state.q ? "Search results" : state.featured ? "Our finest pieces" : "The collection"}
      description={description}
      basePath="/sarees"
      state={state}
      products={result.data}
      meta={result.meta}
      filters={filters}
      categories={categories}
      breadcrumbs={[{ href: "/", label: "Home" }]}
    />
  );
}
