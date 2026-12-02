/**
 * The product list's address (pure, client-safe): `/sarees?q=&fabric=&color=&type=&occasion=&min=&max=
 * &instock=1&featured=1&sort=&page=`, prices in whole rupees. The list filters (fabric, colour, saree
 * type, occasion) may repeat: `?fabric=Organza&fabric=Linen` shows sarees of either. Values the API
 * would refuse are dropped, so an edited or old link still shows a list.
 */
import { MAX_FILTER_VALUES } from "@/modules/catalog/catalog.rules";
import { type PublicProductsQuery, publicProductsQuerySchema } from "@/modules/catalog/catalog.schemas";

export type ListingParams = Record<string, string | string[] | undefined>;

/** The list filters (URL names) that take several values. */
export const LIST_FILTERS = ["fabric", "color", "type", "occasion"] as const;
export type ListFilter = (typeof LIST_FILTERS)[number];

/** The filters a listing link can carry (URL names). */
export interface ListingState {
  q?: string;
  fabric?: string[];
  color?: string[];
  type?: string[];
  occasion?: string[];
  /** Rupees. */
  min?: number;
  /** Rupees. */
  max?: number;
  instock?: boolean;
  /** Only the owner's featured sarees (the premium edit). */
  featured?: boolean;
  sort?: PublicProductsQuery["sort"];
  page?: number;
}

function first(value: string | string[] | undefined): string | undefined {
  const text = Array.isArray(value) ? value[0] : value;
  return text === undefined || text.trim() === "" ? undefined : text;
}

/** Every non-blank value of a repeated parameter, each once (whatever its case), at most MAX_FILTER_VALUES. */
function all(value: string | string[] | undefined): string[] | undefined {
  const values = (Array.isArray(value) ? value : value === undefined ? [] : [value])
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "" && entry.length <= 80);
  const seen = new Set<string>();
  const kept = values.filter((entry) => {
    const key = entry.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return kept.length > 0 ? kept.slice(0, MAX_FILTER_VALUES) : undefined;
}

function rupees(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d{1,7}$/.test(value)) return undefined;
  return Number(value);
}

/** What a listing address asks for, keeping only what is valid. */
export function readListingState(params: ListingParams): ListingState {
  const state: ListingState = {
    q: first(params.q),
    fabric: all(params.fabric),
    color: all(params.color),
    type: all(params.type),
    occasion: all(params.occasion),
    min: rupees(first(params.min)),
    max: rupees(first(params.max)),
    instock: first(params.instock) === "1",
    featured: first(params.featured) === "1",
    sort: undefined,
    page: undefined,
  };
  const sort = first(params.sort);
  if (sort === "newest" || sort === "price_asc" || sort === "price_desc") state.sort = sort;
  const page = first(params.page);
  if (page && /^\d{1,3}$/.test(page) && Number(page) >= 1) state.page = Number(page);
  if (state.min !== undefined && state.max !== undefined && state.min > state.max) state.max = undefined;
  return state;
}

/** The catalog query for a listing (the category comes from the page's address). */
export function listingQuery(state: ListingState, category?: string): PublicProductsQuery {
  const input = {
    q: state.q,
    category,
    fabric: state.fabric,
    color: state.color,
    sareeType: state.type,
    occasion: state.occasion,
    minPrice: state.min === undefined ? undefined : state.min * 100,
    maxPrice: state.max === undefined ? undefined : state.max * 100,
    featured: state.featured ? "1" : undefined,
    inStock: state.instock ? "1" : undefined,
    sort: state.sort,
    page: state.page,
  };
  let parsed = publicProductsQuerySchema.safeParse(input);
  // Drop whatever the API would refuse (too long, out of range), then try again.
  for (let round = 0; !parsed.success && round < 3; round += 1) {
    const bad = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));
    for (const key of bad) delete (input as Record<string, unknown>)[key];
    parsed = publicProductsQuerySchema.safeParse(input);
  }
  return parsed.success ? parsed.data : publicProductsQuerySchema.parse({ category });
}

/** True when `values` holds `value` (whatever its case). */
export function hasValue(values: readonly string[] | undefined, value: string): boolean {
  const wanted = value.toLowerCase();
  return (values ?? []).some((entry) => entry.toLowerCase() === wanted);
}

/** `values` with `value` added, or taken out when it is there already (undefined when none is left). */
export function toggleValue(values: readonly string[] | undefined, value: string): string[] | undefined {
  const next = hasValue(values, value)
    ? (values ?? []).filter((entry) => entry.toLowerCase() !== value.toLowerCase())
    : [...(values ?? []), value];
  return next.length > 0 ? next : undefined;
}

/**
 * A listing link with some filters changed (`undefined` removes one). Changing anything but the page
 * goes back to page 1; defaults (newest first, page 1) are left out.
 */
export function listingHref(basePath: string, state: ListingState, changes: Partial<ListingState> = {}): string {
  const next: ListingState = { ...state, ...changes };
  if (!("page" in changes)) next.page = undefined;
  const params = new URLSearchParams();
  if (next.q) params.set("q", next.q);
  for (const key of LIST_FILTERS) {
    for (const value of next[key] ?? []) params.append(key, value);
  }
  if (next.min !== undefined) params.set("min", String(next.min));
  if (next.max !== undefined) params.set("max", String(next.max));
  if (next.instock) params.set("instock", "1");
  if (next.featured) params.set("featured", "1");
  if (next.sort && next.sort !== "newest") params.set("sort", next.sort);
  if (next.page && next.page > 1) params.set("page", String(next.page));
  const text = params.toString();
  return text ? `${basePath}?${text}` : basePath;
}

/** True when any filter (not the sort or page) is on. */
export function hasFilters(state: ListingState): boolean {
  return Boolean(
    state.q ||
    LIST_FILTERS.some((key) => (state[key]?.length ?? 0) > 0) ||
    state.min !== undefined ||
    state.max !== undefined ||
    state.instock ||
    state.featured,
  );
}

/** Price bands for the filter (rupees; `max` undefined = and above), shown where the shop has products. */
export const PRICE_BANDS: { label: string; min?: number; max?: number }[] = [
  { label: "Under ₹2,000", max: 1999 },
  { label: "₹2,000 – ₹5,000", min: 2000, max: 5000 },
  { label: "₹5,000 – ₹10,000", min: 5000, max: 10000 },
  { label: "₹10,000 – ₹25,000", min: 10000, max: 25000 },
  { label: "Above ₹25,000", min: 25000 },
];

/** The bands that hold any product of a price range (paise), or all of them when it is unknown. */
export function priceBandsFor(range: { min: number; max: number } | null): typeof PRICE_BANDS {
  if (!range) return [];
  return PRICE_BANDS.filter((band) => {
    const low = (band.min ?? 0) * 100;
    const high = band.max === undefined ? Number.POSITIVE_INFINITY : band.max * 100 + 99;
    return range.max >= low && range.min <= high;
  });
}
