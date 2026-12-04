import "server-only";

import { Prisma } from "@/generated/prisma/client";
import { pageMeta, type Paginated } from "@/lib/api/pagination";
import { db } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { formatINR } from "@/lib/money";
import { publicImageUrl } from "@/lib/storage/public-url";
import { thumbnailKeyFor } from "@/lib/storage/types";
import { priceWithShopRules, type ResolvedLine } from "@/modules/orders/orders.lines";
import { discountAmount } from "@/modules/products/pricing.rules";
import { SETTINGS_DEFAULTS, SETTINGS_ID } from "@/modules/settings/settings.service";
import { DEFAULT_SHOP_RULES } from "@/modules/settings/shop-rules";

import { cachedCatalog } from "./catalog.cache";
import {
  type PublicImageRow,
  type PublicShopRow,
  type PublicVariantRow,
  toPublicCard,
  toPublicCategory,
  toPublicHomeBanner,
  toPublicProduct,
  toPublicShop,
} from "./catalog.mappers";
import { isChargeable, PUBLIC_PAGE_SIZE, type PublicSort, searchWords, stockStatus } from "./catalog.rules";
import type { CartQuote, PublicFiltersQuery, PublicProductsQuery } from "./catalog.schemas";
import type {
  CartLineProblem,
  CartQuoteDto,
  CartQuoteLineDto,
  DeliveryCheckDto,
  PublicCategoryDto,
  PublicFiltersDto,
  PublicFilterValueDto,
  PublicHomeBannerDto,
  PublicProductCardDto,
  PublicProductDto,
  PublicShopDto,
} from "./catalog.types";

/**
 * The public catalog for the shop website (`/api/public/...`, no sign-in; docs/storefront-plan.md §4).
 *
 * - Runs as the shop app's database user `saree_store`, which may read only the columns these queries
 *   name (scripts/db/roles.mjs): every query selects explicitly, and every answer goes through an
 *   allow-list mapper (catalog.mappers.ts).
 * - Shows only ACTIVE products in an ACTIVE category with at least one ACTIVE variant.
 * - Answers come from the catalog cache (catalog.cache.ts: keyed by the catalog version, at most a
 *   minute old); the cart quote reads stock live.
 */

// ───────────── Shop details and rules ─────────────

const SETTINGS_SELECT = {
  shopName: true,
  logoKey: true,
  businessEmail: true,
  businessPhone: true,
  whatsappNumber: true,
  gstRegistered: true,
  gstin: true,
  defaultShippingCharge: true,
  codEnabled: true,
  codFee: true,
  freeShippingFrom: true,
  codMaxOrderTotal: true,
  returnWindowDays: true,
  fewLeftAt: true,
} satisfies Prisma.BusinessSettingsSelect;

type PublicSettings = PublicShopRow & { fewLeftAt: number };

/** What a shop that has never saved its settings shows (the shop app cannot create the row). */
const NEW_SHOP_SETTINGS: PublicSettings = {
  shopName: SETTINGS_DEFAULTS.shopName,
  logoKey: null,
  businessEmail: null,
  businessPhone: null,
  whatsappNumber: null,
  gstRegistered: false,
  gstin: null,
  defaultShippingCharge: SETTINGS_DEFAULTS.defaultShippingCharge,
  codEnabled: DEFAULT_SHOP_RULES.codEnabled,
  codFee: DEFAULT_SHOP_RULES.codFee,
  freeShippingFrom: DEFAULT_SHOP_RULES.freeShippingFrom,
  codMaxOrderTotal: DEFAULT_SHOP_RULES.codMaxOrderTotal,
  returnWindowDays: DEFAULT_SHOP_RULES.returnWindowDays,
  fewLeftAt: DEFAULT_SHOP_RULES.fewLeftAt,
};

function publicSettings(): Promise<PublicSettings> {
  return cachedCatalog(
    "settings",
    async () =>
      (await db.businessSettings.findUnique({ where: { id: SETTINGS_ID }, select: SETTINGS_SELECT })) ??
      NEW_SHOP_SETTINGS,
  );
}

/** GET /api/public/shop. */
export async function getPublicShop(): Promise<PublicShopDto> {
  return toPublicShop(await publicSettings(), publicImageUrl);
}

// ───────────── Products ─────────────

/** Products the website shows (`p`, joined with its category `c`). */
const VISIBLE = Prisma.sql`p.status = 'ACTIVE' AND c.status = 'ACTIVE' AND EXISTS (
  SELECT 1 FROM product_variants av WHERE av.product_id = p.id AND av.status = 'ACTIVE')`;

/** The same, as a Prisma filter. */
const VISIBLE_WHERE = {
  status: "ACTIVE",
  category: { status: "ACTIVE" },
  variants: { some: { status: "ACTIVE" } },
} satisfies Prisma.ProductWhereInput;

const IMAGE_SELECT = {
  variantId: true,
  storageKey: true,
  thumbnailKey: true,
  altText: true,
  width: true,
  height: true,
} satisfies Prisma.ProductImageSelect;

/**
 * Photos the website may show: the product's own, or those of a colour on sale. Never a hidden or not
 * yet launched colour's photo (cards, lists and the cart would otherwise show it, and its id).
 */
const SHOWN_IMAGE_WHERE = {
  OR: [{ variantId: null }, { variant: { status: "ACTIVE" } }],
} satisfies Prisma.ProductImageWhereInput;

/** Lowest sort order first: the first photo is the main one (as in the admin). */
const IMAGE_ORDER: Prisma.ProductImageOrderByWithRelationInput[] = [
  { sortOrder: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
];

const VARIANT_SELECT = {
  id: true,
  name: true,
  isDefault: true,
  color: true,
  pattern: true,
  design: true,
  sellingPrice: true,
  inventory: { select: { availableQuantity: true } },
} satisfies Prisma.ProductVariantSelect;

const VARIANT_ORDER: Prisma.ProductVariantOrderByWithRelationInput[] = [{ sortOrder: "asc" }, { id: "asc" }];

const CARD_SELECT = {
  id: true,
  name: true,
  slug: true,
  isFeatured: true,
  createdAt: true,
  mrp: true,
  sellingPrice: true,
  discountType: true,
  discountValue: true,
  category: { select: { name: true, slug: true } },
  variants: { where: { status: "ACTIVE" }, orderBy: VARIANT_ORDER, select: VARIANT_SELECT },
  // The main photo and the next ones: the card shows the next photo of the whole product on hover.
  images: { where: SHOWN_IMAGE_WHERE, orderBy: IMAGE_ORDER, take: 4, select: IMAGE_SELECT },
} satisfies Prisma.ProductSelect;

const DETAIL_SELECT = {
  ...CARD_SELECT,
  shortDescription: true,
  description: true,
  fabric: true,
  sareeType: true,
  color: true,
  pattern: true,
  design: true,
  weavingType: true,
  borderType: true,
  palluDesign: true,
  workType: true,
  occasions: true,
  sareeLengthCm: true,
  sareeWidthCm: true,
  hasBlousePiece: true,
  blousePieceDetails: true,
  washCare: true,
  countryOfOrigin: true,
  additionalSpecs: true,
  images: { where: SHOWN_IMAGE_WHERE, orderBy: IMAGE_ORDER, select: IMAGE_SELECT },
} satisfies Prisma.ProductSelect;

type VariantRecord = Prisma.ProductVariantGetPayload<{ select: typeof VARIANT_SELECT }>;

function toVariantRow(variant: VariantRecord): PublicVariantRow {
  return {
    id: variant.id,
    name: variant.name,
    isDefault: variant.isDefault,
    color: variant.color,
    pattern: variant.pattern,
    design: variant.design,
    sellingPrice: variant.sellingPrice,
    available: variant.inventory?.availableQuantity ?? 0,
  };
}

const ORDER_BY: Record<PublicSort, Prisma.Sql> = {
  newest: Prisma.sql`p.created_at DESC, p.id DESC`,
  price_asc: Prisma.sql`p.final_price ASC, p.created_at DESC, p.id DESC`,
  price_desc: Prisma.sql`p.final_price DESC, p.created_at DESC, p.id DESC`,
};

/** Lower-cased values of a list filter (compared with lower-cased, trimmed columns). */
function lowered(values: readonly string[]): string[] {
  return values.map((value) => value.toLowerCase());
}

/**
 * The list's filters. Text filters ignore case and surrounding spaces; a list filter matches any of its
 * values; a colour matches a variant's too.
 */
function listConditions(query: PublicProductsQuery): Prisma.Sql[] {
  const conditions: Prisma.Sql[] = [VISIBLE];
  // Each search word must appear somewhere (strpos: no LIKE wildcards to escape).
  for (const word of searchWords(query.q)) {
    conditions.push(
      Prisma.sql`strpos(lower(concat_ws(' ', p.name, p.fabric, p.color, p.saree_type, c.name)), ${word}) > 0`,
    );
  }
  if (query.category) conditions.push(Prisma.sql`c.slug = ${query.category}`);
  if (query.fabric) conditions.push(Prisma.sql`lower(btrim(p.fabric)) = ANY(${lowered(query.fabric)}::text[])`);
  if (query.sareeType) {
    conditions.push(Prisma.sql`lower(btrim(p.saree_type)) = ANY(${lowered(query.sareeType)}::text[])`);
  }
  if (query.color) {
    const colors = lowered(query.color);
    conditions.push(Prisma.sql`(lower(btrim(p.color)) = ANY(${colors}::text[]) OR EXISTS (
      SELECT 1 FROM product_variants cv
       WHERE cv.product_id = p.id AND cv.status = 'ACTIVE' AND lower(btrim(cv.color)) = ANY(${colors}::text[])))`);
  }
  if (query.occasion) {
    conditions.push(Prisma.sql`EXISTS (
      SELECT 1 FROM unnest(p.occasions) AS o(name) WHERE lower(btrim(o.name)) = ANY(${lowered(query.occasion)}::text[]))`);
  }
  if (query.minPrice !== undefined) conditions.push(Prisma.sql`p.final_price >= ${query.minPrice}`);
  if (query.maxPrice !== undefined) conditions.push(Prisma.sql`p.final_price <= ${query.maxPrice}`);
  if (query.featured) conditions.push(Prisma.sql`p.is_featured`);
  if (query.inStock) {
    conditions.push(Prisma.sql`EXISTS (
      SELECT 1 FROM product_variants sv JOIN inventory si ON si.variant_id = sv.id
       WHERE sv.product_id = p.id AND sv.status = 'ACTIVE' AND si.available_quantity > 0)`);
  }
  return conditions;
}

/**
 * GET /api/public/products: pages of 24, newest first or by price. Sorting and the price filter use the
 * product's price; a product whose variants cost more or less shows "from" its lowest price.
 */
export function listPublicProducts(query: PublicProductsQuery): Promise<Paginated<PublicProductCardDto>> {
  return cachedCatalog(`products:${JSON.stringify(query)}`, async () => {
    const where = Prisma.join(listConditions(query), " AND ");
    const offset = (query.page - 1) * PUBLIC_PAGE_SIZE;
    const [countRows, idRows, settings] = await Promise.all([
      db.$queryRaw<{ total: bigint | number }[]>`
        SELECT count(*) AS total FROM products p JOIN categories c ON c.id = p.category_id WHERE ${where}`,
      db.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM products p JOIN categories c ON c.id = p.category_id
         WHERE ${where} ORDER BY ${ORDER_BY[query.sort]} LIMIT ${PUBLIC_PAGE_SIZE} OFFSET ${offset}`,
      publicSettings(),
    ]);
    const meta = pageMeta(query.page, PUBLIC_PAGE_SIZE, Number(countRows[0]?.total ?? 0));
    const ids = idRows.map((row) => row.id);
    if (ids.length === 0) return { data: [], meta };

    const rows = await db.product.findMany({ where: { id: { in: ids } }, select: CARD_SELECT });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const data = ids.flatMap((id) => {
      const row = byId.get(id);
      if (!row) return [];
      return [toPublicCard(row, row.variants.map(toVariantRow), row.images, settings.fewLeftAt, publicImageUrl)];
    });
    return { data, meta };
  });
}

/** GET /api/public/products/{slug}: the product page (its active variants, and their photos). */
export function getPublicProduct(slug: string): Promise<PublicProductDto> {
  return cachedCatalog(`product:${slug}`, async () => {
    const [row, settings] = await Promise.all([
      db.product.findFirst({ where: { slug, ...VISIBLE_WHERE }, select: DETAIL_SELECT }),
      publicSettings(),
    ]);
    // Not cached: unknown addresses must not crowd real products out of the cache.
    if (!row) throw new NotFoundError("Product");
    const variants = row.variants.map(toVariantRow);
    const activeIds = new Set(variants.map((variant) => variant.id));
    const images: PublicImageRow[] = row.images.filter(
      (image) => image.variantId === null || activeIds.has(image.variantId),
    );
    return toPublicProduct(row, variants, images, settings.fewLeftAt, publicImageUrl);
  });
}

/** The most product addresses the sitemap lists (search engines take 50,000 a file). */
const SITEMAP_MAX_PRODUCTS = 10_000;

/** The website's product and category addresses, for the sitemap (newest products first). */
export function listPublicSitemap(): Promise<{ products: string[]; categories: string[] }> {
  return cachedCatalog("sitemap", async () => {
    const [products, categories] = await Promise.all([
      db.$queryRaw<{ slug: string }[]>`
        SELECT p.slug FROM products p JOIN categories c ON c.id = p.category_id
         WHERE ${VISIBLE} ORDER BY p.created_at DESC, p.id DESC LIMIT ${SITEMAP_MAX_PRODUCTS}`,
      db.$queryRaw<{ slug: string }[]>`
        SELECT slug FROM categories WHERE status = 'ACTIVE' ORDER BY display_order, name, id`,
    ]);
    return { products: products.map((row) => row.slug), categories: categories.map((row) => row.slug) };
  });
}

// ───────────── Home page ─────────────

/** The home page slideshow: the shown banners, in the owner's order. */
export function listPublicHomeBanners(): Promise<PublicHomeBannerDto[]> {
  return cachedCatalog("home-banners", async () => {
    const rows = await db.homeBanner.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
      select: { title: true, subtitle: true, imageKey: true, linkUrl: true, buttonLabel: true },
    });
    return rows.map((row) => toPublicHomeBanner(row, publicImageUrl));
  });
}

// ───────────── Categories and filters ─────────────

/** GET /api/public/categories: the active categories in the owner's order, with how many products show. */
export function listPublicCategories(): Promise<PublicCategoryDto[]> {
  return cachedCatalog("categories", async () => {
    const rows = await db.$queryRaw<
      { name: string; slug: string; description: string | null; image_key: string | null; product_count: number }[]
    >`
      SELECT c.name, c.slug, c.description, c.image_key,
             (SELECT count(*) FROM products p
               WHERE p.category_id = c.id AND p.status = 'ACTIVE'
                 AND EXISTS (SELECT 1 FROM product_variants av WHERE av.product_id = p.id AND av.status = 'ACTIVE')
             )::int AS product_count
        FROM categories c
       WHERE c.status = 'ACTIVE'
       ORDER BY c.display_order, c.name, c.id`;
    return rows.map((row) =>
      toPublicCategory(
        { name: row.name, slug: row.slug, description: row.description, imageKey: row.image_key },
        row.product_count,
        publicImageUrl,
        thumbnailKeyFor,
      ),
    );
  });
}

async function facet(query: Prisma.Sql): Promise<PublicFilterValueDto[]> {
  const rows = await db.$queryRaw<{ value: string; count: number }[]>(query);
  return rows
    .map((row) => ({ value: row.value, count: Number(row.count) }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * GET /api/public/filters: the values the list's filters can take (with how many products have each)
 * and the price range, over the whole shop or one category. Values differing only in case or spaces
 * are one value.
 */
export function getPublicFilters(query: PublicFiltersQuery): Promise<PublicFiltersDto> {
  return cachedCatalog(`filters:${query.category ?? ""}`, async () => {
    const scope = query.category ? Prisma.sql`${VISIBLE} AND c.slug = ${query.category}` : VISIBLE;
    const visible = Prisma.sql`SELECT p.id, p.fabric, p.color, p.saree_type, p.occasions, p.final_price
      FROM products p JOIN categories c ON c.id = p.category_id WHERE ${scope}`;
    const [fabrics, sareeTypes, occasions, colors, priceRows] = await Promise.all([
      facet(Prisma.sql`SELECT min(btrim(v.fabric)) AS value, count(*)::int AS count FROM (${visible}) v
        WHERE btrim(coalesce(v.fabric, '')) <> '' GROUP BY lower(btrim(v.fabric))`),
      facet(Prisma.sql`SELECT min(btrim(v.saree_type)) AS value, count(*)::int AS count FROM (${visible}) v
        WHERE btrim(coalesce(v.saree_type, '')) <> '' GROUP BY lower(btrim(v.saree_type))`),
      facet(Prisma.sql`SELECT min(btrim(o.name)) AS value, count(DISTINCT v.id)::int AS count
        FROM (${visible}) v CROSS JOIN LATERAL unnest(v.occasions) AS o(name)
        WHERE btrim(o.name) <> '' GROUP BY lower(btrim(o.name))`),
      facet(Prisma.sql`SELECT min(btrim(x.color)) AS value, count(DISTINCT x.id)::int AS count FROM (
          SELECT v.id, v.color FROM (${visible}) v
          UNION ALL
          SELECT av.product_id, av.color FROM product_variants av JOIN (${visible}) v ON v.id = av.product_id
           WHERE av.status = 'ACTIVE'
        ) x
        WHERE btrim(coalesce(x.color, '')) <> '' GROUP BY lower(btrim(x.color))`),
      db.$queryRaw<{ min: number | null; max: number | null }[]>(
        Prisma.sql`SELECT min(v.final_price) AS min, max(v.final_price) AS max FROM (${visible}) v`,
      ),
    ]);
    const range = priceRows[0];
    return {
      fabrics,
      colors,
      sareeTypes,
      occasions,
      price:
        range && range.min !== null && range.max !== null ? { min: Number(range.min), max: Number(range.max) } : null,
    };
  });
}

// ───────────── Delivery and the cart ─────────────

/**
 * GET /api/public/delivery: whether the shop delivers to a PIN code, at what charge, and whether cash on
 * delivery is possible. With the manual courier the shop delivers across India. A courier's own PIN-code
 * check needs its API token, which only the admin app holds: checkout (storefront step 6) adds it
 * through the admin app.
 */
export async function checkDelivery(pincode: string): Promise<DeliveryCheckDto> {
  const settings = await publicSettings();
  return {
    pincode,
    deliverable: true,
    deliveryCharge: settings.defaultShippingCharge,
    freeDeliveryFrom: settings.freeShippingFrom,
    cod: { available: settings.codEnabled, fee: settings.codFee, maxOrderTotal: settings.codMaxOrderTotal },
  };
}

const CART_SELECT = {
  id: true,
  name: true,
  isDefault: true,
  status: true,
  sellingPrice: true,
  inventory: { select: { availableQuantity: true } },
  product: {
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      mrp: true,
      sellingPrice: true,
      discountType: true,
      discountValue: true,
      category: { select: { status: true } },
      images: {
        where: SHOWN_IMAGE_WHERE,
        orderBy: IMAGE_ORDER,
        take: 1,
        select: { storageKey: true, thumbnailKey: true },
      },
    },
  },
} satisfies Prisma.ProductVariantSelect;

const PROBLEM_MESSAGES: Record<CartLineProblem, string> = {
  UNAVAILABLE: "This item is no longer available.",
  SOLD_OUT: "Sold out.",
  NOT_ENOUGH_STOCK: "Not enough left for this quantity. Choose fewer.",
};

/**
 * POST /api/public/cart/quote: today's prices, stock status and totals for a cart, with the shop rules
 * (delivery charge, free delivery, the COD fee and limit). Writes nothing and is never cached. A line
 * that cannot be bought as it is says why (never how many are left) and is left out of the totals.
 */
export async function quoteCart(input: CartQuote): Promise<CartQuoteDto> {
  const [settings, variants] = await Promise.all([
    publicSettings(),
    db.productVariant.findMany({
      where: { id: { in: input.items.map((item) => item.variantId) } },
      select: CART_SELECT,
    }),
  ]);
  const byId = new Map(variants.map((variant) => [variant.id, variant]));

  const lines: CartQuoteLineDto[] = [];
  const priced: ResolvedLine[] = [];
  const pricedIndex: number[] = [];
  let savings = 0;
  for (const item of input.items) {
    const variant = byId.get(item.variantId);
    const product = variant?.product;
    const visible =
      variant !== undefined &&
      product !== undefined &&
      variant.status === "ACTIVE" &&
      product.status === "ACTIVE" &&
      product.category.status === "ACTIVE";
    const sellingPrice = visible ? (variant.sellingPrice ?? product.sellingPrice) : 0;
    const discountPerUnit = visible ? discountAmount(sellingPrice, product.discountType, product.discountValue) : 0;
    if (!visible || !isChargeable({ sellingPrice, discountPerUnit, mrp: product.mrp })) {
      // Nothing about an item the website does not show (it may not be launched yet).
      lines.push({
        variantId: item.variantId,
        productName: null,
        variantName: null,
        slug: null,
        thumbnailUrl: null,
        quantity: item.quantity,
        unitMrp: null,
        unitPrice: null,
        lineTotal: 0,
        stockStatus: null,
        problem: "UNAVAILABLE",
        message: PROBLEM_MESSAGES.UNAVAILABLE,
      });
      continue;
    }
    const available = variant.inventory?.availableQuantity ?? 0;
    const problem: CartLineProblem | null =
      available <= 0 ? "SOLD_OUT" : available < item.quantity ? "NOT_ENOUGH_STOCK" : null;
    const unitPrice = sellingPrice - discountPerUnit;
    const image = product.images[0];
    lines.push({
      variantId: variant.id,
      productName: product.name,
      variantName: variant.isDefault ? null : variant.name,
      slug: product.slug,
      thumbnailUrl: image ? publicImageUrl(image.thumbnailKey ?? image.storageKey) : null,
      quantity: item.quantity,
      unitMrp: product.mrp,
      unitPrice,
      lineTotal: 0,
      stockStatus: stockStatus(available, settings.fewLeftAt),
      problem,
      message: problem ? PROBLEM_MESSAGES[problem] : null,
    });
    if (problem) continue;
    savings += (product.mrp - unitPrice) * item.quantity;
    pricedIndex.push(lines.length - 1);
    priced.push({
      variantId: variant.id,
      productId: product.id,
      productName: product.name,
      variantName: variant.isDefault ? null : variant.name,
      sku: "",
      hsnCode: null,
      quantity: item.quantity,
      sellable: true,
      availableStock: available,
      unitMrp: product.mrp,
      unitPrice: sellingPrice,
      unitDiscount: discountPerUnit,
      unitCost: 0,
      taxRateBps: 0,
    });
  }

  const rules = {
    codFee: settings.codFee,
    shippingCharge: settings.defaultShippingCharge,
    freeShippingFrom: settings.freeShippingFrom,
  };
  const totals = priced.length
    ? priceWithShopRules(
        priced,
        { orderDiscount: { type: "NONE", value: 0 }, paymentMode: input.paymentMode, gstApplicable: false },
        rules,
      )
    : null;
  totals?.lines.forEach((line, index) => {
    const target = lines[pricedIndex[index]!];
    if (target) target.lineTotal = line.lineTotal;
  });

  const items = totals?.itemsSubtotal ?? 0;
  const delivery = totals?.shippingCharge ?? 0;
  // What the order would come to paid cash on delivery, for the COD limit.
  const codTotal = items + delivery + settings.codFee;
  const cod = !settings.codEnabled
    ? { available: false, reason: "Cash on delivery is not offered at the moment." }
    : codTotal > settings.codMaxOrderTotal
      ? {
          available: false,
          reason: `Cash on delivery is possible for orders up to ${formatINR(settings.codMaxOrderTotal)}.`,
        }
      : { available: true, reason: null };

  return {
    lines,
    paymentMode: input.paymentMode,
    totals: {
      items,
      savings,
      delivery,
      codFee: totals?.codFee ?? 0,
      total: totals?.grandTotal ?? 0,
    },
    cod,
    canCheckout:
      priced.length > 0 &&
      lines.every((line) => line.problem === null) &&
      (input.paymentMode !== "COD" || cod.available),
  };
}
