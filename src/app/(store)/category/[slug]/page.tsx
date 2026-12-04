import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { ListingView } from "@/components/store/listing/listing-view";
import { hasFilters, listingQuery, readListingState } from "@/lib/store/listing";
import { shortCollectionName, weaveLine } from "@/lib/store/weaves";
import { publicSlugSchema } from "@/modules/catalog/catalog.schemas";
import { getPublicFilters, listPublicCategories, listPublicProducts } from "@/modules/catalog/catalog.service";

async function findCategory(slug: string) {
  const parsed = publicSlugSchema.safeParse(slug);
  if (!parsed.success) return null;
  return (await listPublicCategories()).find((category) => category.slug === parsed.data) ?? null;
}

export async function generateMetadata({ params, searchParams }: PageProps<"/category/[slug]">): Promise<Metadata> {
  await connection();
  const category = await findCategory((await params).slug);
  if (!category) return { title: "Page not found", robots: { index: false, follow: false } };
  const state = readListingState(await searchParams);
  const filtered = hasFilters(state) || (state.page ?? 1) > 1 || Boolean(state.sort);
  return {
    title: category.name,
    description: category.description ?? `${category.name}: browse the collection, filter by fabric, colour and price.`,
    alternates: { canonical: `/category/${category.slug}` },
    openGraph: category.imageUrl ? { images: [{ url: category.imageUrl }] } : undefined,
    robots: filtered ? { index: false, follow: true } : undefined,
  };
}

/** One category's sarees, with filters. */
export default async function CategoryPage({ params, searchParams }: PageProps<"/category/[slug]">) {
  await connection();
  const category = await findCategory((await params).slug);
  if (!category) notFound();
  const state = readListingState(await searchParams);
  const [result, filters, categories] = await Promise.all([
    listPublicProducts(listingQuery(state, category.slug)),
    getPublicFilters({ category: category.slug }),
    listPublicCategories(),
  ]);
  return (
    <ListingView
      title={shortCollectionName(category.name)}
      eyebrowText={weaveLine(category.name) ?? "The collection"}
      description={category.description}
      basePath={`/category/${category.slug}`}
      state={state}
      products={result.data}
      meta={result.meta}
      filters={filters}
      categories={categories}
      currentCategory={category.slug}
      breadcrumbs={[
        { href: "/", label: "Home" },
        { href: "/sarees", label: "Sarees" },
      ]}
    />
  );
}
