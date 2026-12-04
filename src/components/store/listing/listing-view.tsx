import { X } from "lucide-react";
import Link from "next/link";

import { ProductGrid } from "@/components/store/product-card";
import { PageContainer } from "@/components/store/section-heading";
import { eyebrow, pageEnd } from "@/components/store/ui";
import type { PageMeta } from "@/lib/api/pagination";
import {
  hasFilters,
  LIST_FILTERS,
  listingHref,
  type ListingState,
  PRICE_BANDS,
  toggleValue,
} from "@/lib/store/listing";
import { shortCollectionName } from "@/lib/store/weaves";
import { cn } from "@/lib/utils";
import type { PublicCategoryDto, PublicFiltersDto, PublicProductCardDto } from "@/modules/catalog/catalog.types";

import { FilterPanel } from "./filter-panel";
import { FilterSheet } from "./filter-sheet";
import { SortSelect } from "./sort-select";

function activeChips(basePath: string, state: ListingState): { label: string; href: string }[] {
  const chips: { label: string; href: string }[] = [];
  if (state.q) chips.push({ label: `“${state.q}”`, href: listingHref(basePath, state, { q: undefined }) });
  if (state.featured) chips.push({ label: "Heirloom edit", href: listingHref(basePath, state, { featured: false }) });
  if (state.min !== undefined || state.max !== undefined) {
    const band = PRICE_BANDS.find((entry) => entry.min === state.min && entry.max === state.max);
    const label = band?.label ?? `₹${state.min ?? 0} – ${state.max === undefined ? "any" : `₹${state.max}`}`;
    chips.push({ label, href: listingHref(basePath, state, { min: undefined, max: undefined }) });
  }
  for (const key of LIST_FILTERS) {
    for (const value of state[key] ?? []) {
      chips.push({ label: value, href: listingHref(basePath, state, { [key]: toggleValue(state[key], value) }) });
    }
  }
  if (state.instock) chips.push({ label: "In stock", href: listingHref(basePath, state, { instock: false }) });
  return chips;
}

function Pagination({ basePath, state, meta }: { basePath: string; state: ListingState; meta: PageMeta }) {
  if (meta.totalPages <= 1) return null;
  const page = meta.page;
  const pages = [...new Set([1, page - 1, page, page + 1, meta.totalPages])]
    .filter((entry) => entry >= 1 && entry <= meta.totalPages)
    .sort((a, b) => a - b);
  const step = "text-sm font-medium text-store-ink underline-offset-4 hover:underline";
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-4 border-t border-store-hairline pt-8">
      {page > 1 ? (
        <Link href={listingHref(basePath, state, { page: page - 1 })} className={step} rel="prev">
          ← Previous
        </Link>
      ) : (
        <span />
      )}
      <ol className="flex items-center gap-1">
        {pages.map((entry, index) => (
          <li key={entry} className="flex items-center">
            {index > 0 && entry - pages[index - 1]! > 1 ? <span className="px-2 text-muted-foreground">…</span> : null}
            <Link
              href={listingHref(basePath, state, { page: entry })}
              aria-current={entry === page ? "page" : undefined}
              className={cn(
                "flex size-9 items-center justify-center text-sm tabular-nums",
                entry === page
                  ? "border-b border-store-maroon font-medium text-store-maroon"
                  : "text-store-ink-soft hover:text-store-ink",
              )}
            >
              {entry}
            </Link>
          </li>
        ))}
      </ol>
      {page < meta.totalPages ? (
        <Link href={listingHref(basePath, state, { page: page + 1 })} className={step} rel="next">
          Next →
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}

/** A page of sarees: the title, the collections, the filters and sort, then the sarees and page links. */
export function ListingView({
  title,
  eyebrowText,
  description,
  basePath,
  state,
  products,
  meta,
  filters,
  categories,
  currentCategory,
  breadcrumbs,
}: {
  title: string;
  /** The small line above the title ("The collection", "Search"). */
  eyebrowText?: string;
  description?: string | null;
  basePath: string;
  state: ListingState;
  products: PublicProductCardDto[];
  meta: PageMeta;
  filters: PublicFiltersDto;
  categories?: PublicCategoryDto[];
  currentCategory?: string;
  breadcrumbs?: { href: string; label: string }[];
}) {
  const chips = activeChips(basePath, state);
  const clearHref = listingHref(basePath, {}, { sort: state.sort });
  const collections = (categories ?? []).filter((category) => category.productCount > 0);
  const tabClass = (active: boolean) =>
    cn(
      "flex h-11 shrink-0 items-center border-b-2 text-[0.85rem] whitespace-nowrap transition-colors",
      active
        ? "border-store-maroon font-medium text-store-ink"
        : "border-transparent text-store-ink-soft hover:text-store-ink",
    );

  return (
    <div className={pageEnd}>
      <PageContainer wide className="pt-6">
        {breadcrumbs ? (
          <nav aria-label="Breadcrumb" className="text-xs text-muted-foreground">
            <ol className="flex flex-wrap items-center gap-1.5">
              {breadcrumbs.map((crumb) => (
                <li key={crumb.href} className="flex items-center gap-1.5">
                  <Link
                    href={crumb.href}
                    className="inline-flex min-h-6 items-center hover:text-store-ink hover:underline"
                  >
                    {crumb.label}
                  </Link>
                  <span aria-hidden="true">/</span>
                </li>
              ))}
              <li aria-current="page" className="text-store-ink">
                {title}
              </li>
            </ol>
          </nav>
        ) : null}
        <header className="grid gap-6 pt-10 pb-10 md:grid-cols-12 md:items-end md:gap-10 md:pt-14">
          <div className="flex flex-col gap-4 md:col-span-7">
            {eyebrowText ? <p className={eyebrow}>{eyebrowText}</p> : null}
            <h1 className="text-[2.75rem] leading-[1.02] text-store-ink sm:text-6xl lg:text-7xl">{title}</h1>
          </div>
          <div className="flex flex-col gap-3 md:col-span-5 md:pb-2">
            {description ? <p className="text-[0.95rem] leading-relaxed text-store-ink-soft">{description}</p> : null}
            <p className="text-xs tracking-[0.06em] text-muted-foreground" aria-live="polite">
              {meta.total} {meta.total === 1 ? "saree" : "sarees"}
            </p>
          </div>
        </header>
      </PageContainer>

      {collections.length > 0 ? (
        <div className="border-y border-store-hairline">
          <PageContainer wide>
            <nav aria-label="Collections" className="store-no-scrollbar -mx-5 overflow-x-auto px-5 sm:mx-0 sm:px-0">
              <ul className="flex gap-7">
                <li>
                  <Link
                    href={listingHref("/sarees", state)}
                    aria-current={!currentCategory ? "page" : undefined}
                    className={tabClass(!currentCategory)}
                  >
                    All sarees
                  </Link>
                </li>
                {collections.map((category) => (
                  <li key={category.slug}>
                    <Link
                      href={listingHref(`/category/${category.slug}`, state)}
                      aria-current={category.slug === currentCategory ? "page" : undefined}
                      className={tabClass(category.slug === currentCategory)}
                    >
                      {shortCollectionName(category.name)}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          </PageContainer>
        </div>
      ) : null}

      <div className="sticky top-16 z-30 border-b border-store-hairline bg-store-paper/95 backdrop-blur-sm lg:top-[4.5rem]">
        <PageContainer wide className="flex items-center gap-5 py-1.5">
          <FilterSheet activeCount={chips.length} total={meta.total} clearHref={clearHref}>
            <FilterPanel basePath={basePath} state={state} filters={filters} />
          </FilterSheet>
          {chips.length > 0 ? (
            <ul
              className="store-no-scrollbar flex min-w-0 flex-1 items-center gap-2 overflow-x-auto"
              aria-label="Filters in use"
            >
              {chips.map((chip) => (
                <li key={chip.href} className="shrink-0">
                  <Link
                    href={chip.href}
                    scroll={false}
                    className="inline-flex h-8 items-center gap-1.5 border border-store-hairline bg-store-surface px-3 text-xs text-store-ink hover:border-store-ink"
                  >
                    {chip.label}
                    <X className="size-3" aria-hidden="true" />
                    <span className="sr-only">(remove)</span>
                  </Link>
                </li>
              ))}
              {hasFilters(state) ? (
                <li className="shrink-0">
                  <Link
                    href={clearHref}
                    scroll={false}
                    className="inline-flex min-h-8 items-center px-1 text-xs text-store-ink underline underline-offset-4"
                  >
                    Clear all
                  </Link>
                </li>
              ) : null}
            </ul>
          ) : (
            <span className="flex-1" />
          )}
          <SortSelect basePath={basePath} state={state} />
        </PageContainer>
      </div>

      <PageContainer wide className="flex flex-col gap-14 pt-10">
        {products.length > 0 ? (
          <ProductGrid products={products} preloadFirst={state.page && state.page > 1 ? 0 : 4} />
        ) : (
          <div className="flex flex-col items-start gap-4 border-t border-store-hairline pt-16">
            <p className="font-heading text-3xl text-store-ink">Nothing matches, yet.</p>
            <p className="max-w-sm text-sm text-muted-foreground">
              Try fewer filters or another word. New sarees arrive every week.
            </p>
            {hasFilters(state) ? (
              <Link href={clearHref} className="text-sm font-medium text-store-ink underline underline-offset-4">
                Show every saree
              </Link>
            ) : null}
          </div>
        )}
        <Pagination basePath={basePath} state={state} meta={meta} />
      </PageContainer>
    </div>
  );
}
