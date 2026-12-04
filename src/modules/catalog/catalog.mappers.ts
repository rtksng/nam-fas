/**
 * Allow-list mappers of the public catalog (pure, client-safe). Every answer of `/api/public/...` is
 * built here, field by field: nothing reaches the website because a query happened to select it. The
 * row types name only what the shop app's database user may read (scripts/db/roles.mjs).
 */
import type { DiscountKind } from "@/modules/products/pricing.rules";

import {
  discountPercent,
  isNewProduct,
  MAX_CARD_COLORS,
  productStockStatus,
  publicVariantPrice,
  stockStatus,
} from "./catalog.rules";
import type {
  PublicCategoryDto,
  PublicCategoryRefDto,
  PublicHomeBannerDto,
  PublicImageDto,
  PublicProductCardDto,
  PublicProductDto,
  PublicShopDto,
  PublicSpecDto,
  PublicVariantDto,
} from "./catalog.types";

/** Storage key → public address (src/lib/storage/public-url.ts on the server). */
export type PublicUrlFor = (key: string) => string;

export interface PublicImageRow {
  variantId: string | null;
  storageKey: string;
  thumbnailKey: string | null;
  altText: string;
  width: number;
  height: number;
}

export function toPublicImage(row: PublicImageRow, urlFor: PublicUrlFor): PublicImageDto {
  const url = urlFor(row.storageKey);
  return {
    url,
    thumbnailUrl: row.thumbnailKey ? urlFor(row.thumbnailKey) : url,
    altText: row.altText,
    width: row.width,
    height: row.height,
    variantId: row.variantId,
  };
}

export interface PublicCategoryRow {
  name: string;
  slug: string;
  description: string | null;
  imageKey: string | null;
}

export function toPublicCategory(
  row: PublicCategoryRow,
  productCount: number,
  urlFor: PublicUrlFor,
  thumbnailKeyFor: (key: string) => string,
): PublicCategoryDto {
  return {
    name: row.name,
    slug: row.slug,
    description: row.description,
    imageUrl: row.imageKey ? urlFor(row.imageKey) : null,
    thumbnailUrl: row.imageKey ? urlFor(thumbnailKeyFor(row.imageKey)) : null,
    productCount,
  };
}

export interface PublicPricingRow {
  mrp: number;
  sellingPrice: number;
  discountType: DiscountKind;
  discountValue: number;
}

/** A variant as the card and the detail page need it (active variants only). */
export interface PublicVariantRow {
  id: string;
  name: string;
  isDefault: boolean;
  color: string | null;
  pattern: string | null;
  design: string | null;
  sellingPrice: number | null;
  available: number;
}

export interface PublicProductRow extends PublicPricingRow {
  name: string;
  slug: string;
  isFeatured: boolean;
  createdAt: Date;
  category: PublicCategoryRefDto;
}

/**
 * The colours a card shows as dots: those of a product with colour choices (named variants), in the
 * owner's order, each once (whatever its case), at most MAX_CARD_COLORS. A single-choice product: none.
 */
export function cardColors(variants: readonly Pick<PublicVariantRow, "isDefault" | "color">[]): string[] {
  const named = variants.filter((variant) => !variant.isDefault);
  if (named.length < 2) return [];
  const seen = new Set<string>();
  const colors: string[] = [];
  for (const variant of named) {
    const color = variant.color?.trim();
    if (!color || seen.has(color.toLowerCase())) continue;
    seen.add(color.toLowerCase());
    colors.push(color);
  }
  return colors.length > 1 ? colors.slice(0, MAX_CARD_COLORS) : [];
}

/** The card's hover photo: the next photo of the product as a whole (not one of a single colour). */
function hoverImageRow(images: readonly PublicImageRow[]): PublicImageRow | null {
  return images.slice(1).find((image) => image.variantId === null) ?? null;
}

/** The price line of a card: the lowest variant price, the highest when they differ, and the discount. */
export function priceSummary(
  product: PublicPricingRow,
  variants: readonly Pick<PublicVariantRow, "sellingPrice">[],
): { price: number; priceMax: number | null; discountPercent: number } {
  const prices = variants.length
    ? variants.map((variant) => publicVariantPrice(product, variant.sellingPrice))
    : [publicVariantPrice(product, null)];
  const price = Math.min(...prices);
  const highest = Math.max(...prices);
  return { price, priceMax: highest > price ? highest : null, discountPercent: discountPercent(product.mrp, price) };
}

/**
 * A product card. `images` are the product's photos in order (the card uses the first and, on hover,
 * the next one of the product as a whole); `now` decides "New".
 */
export function toPublicCard(
  row: PublicProductRow,
  variants: readonly PublicVariantRow[],
  images: readonly PublicImageRow[],
  fewLeftAt: number,
  urlFor: PublicUrlFor,
  now: Date = new Date(),
): PublicProductCardDto {
  const image = images[0] ?? null;
  const hover = hoverImageRow(images);
  return {
    name: row.name,
    slug: row.slug,
    category: { name: row.category.name, slug: row.category.slug },
    ...priceSummary(row, variants),
    mrp: row.mrp,
    image: image ? toPublicImage(image, urlFor) : null,
    hoverImage: hover ? toPublicImage(hover, urlFor) : null,
    stockStatus: productStockStatus(
      variants.map((variant) => variant.available),
      fewLeftAt,
    ),
    isFeatured: row.isFeatured,
    isNew: isNewProduct(row.createdAt, now),
    colors: cardColors(variants),
  };
}

export interface PublicHomeBannerRow {
  title: string;
  subtitle: string | null;
  imageKey: string;
  linkUrl: string;
  buttonLabel: string;
}

export function toPublicHomeBanner(row: PublicHomeBannerRow, urlFor: PublicUrlFor): PublicHomeBannerDto {
  return {
    title: row.title,
    subtitle: row.subtitle,
    imageUrl: urlFor(row.imageKey),
    linkUrl: row.linkUrl,
    buttonLabel: row.buttonLabel,
  };
}

export function toPublicVariant(row: PublicVariantRow, product: PublicPricingRow, fewLeftAt: number): PublicVariantDto {
  const price = publicVariantPrice(product, row.sellingPrice);
  return {
    id: row.id,
    name: row.isDefault ? null : row.name,
    color: row.color,
    pattern: row.pattern,
    design: row.design,
    price,
    mrp: product.mrp,
    discountPercent: discountPercent(product.mrp, price),
    stockStatus: stockStatus(row.available, fewLeftAt),
  };
}

export interface PublicProductDetailRow extends PublicProductRow {
  shortDescription: string | null;
  description: string | null;
  fabric: string | null;
  sareeType: string | null;
  color: string | null;
  pattern: string | null;
  design: string | null;
  weavingType: string | null;
  borderType: string | null;
  palluDesign: string | null;
  workType: string | null;
  occasions: string[];
  sareeLengthCm: number | null;
  sareeWidthCm: number | null;
  hasBlousePiece: boolean;
  blousePieceDetails: string | null;
  washCare: string | null;
  countryOfOrigin: string;
  additionalSpecs: unknown;
}

/** The product's extra specifications: only well-formed `{ label, value }` pairs of text. */
export function publicSpecs(value: unknown): PublicSpecDto[] {
  if (!Array.isArray(value)) return [];
  const specs: PublicSpecDto[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const { label, value: text } = entry as { label?: unknown; value?: unknown };
    if (typeof label === "string" && typeof text === "string" && label.trim() && text.trim()) {
      specs.push({ label: label.trim(), value: text.trim() });
    }
  }
  return specs;
}

export function toPublicProduct(
  row: PublicProductDetailRow,
  variants: readonly PublicVariantRow[],
  images: readonly PublicImageRow[],
  fewLeftAt: number,
  urlFor: PublicUrlFor,
  now: Date = new Date(),
): PublicProductDto {
  const publicImages = images.map((image) => toPublicImage(image, urlFor));
  return {
    ...toPublicCard(row, variants, images, fewLeftAt, urlFor, now),
    shortDescription: row.shortDescription,
    description: row.description,
    attributes: {
      fabric: row.fabric,
      sareeType: row.sareeType,
      color: row.color,
      pattern: row.pattern,
      design: row.design,
      weavingType: row.weavingType,
      borderType: row.borderType,
      palluDesign: row.palluDesign,
      workType: row.workType,
      occasions: [...row.occasions],
      lengthCm: row.sareeLengthCm,
      widthCm: row.sareeWidthCm,
      hasBlousePiece: row.hasBlousePiece,
      blousePieceDetails: row.blousePieceDetails,
      washCare: row.washCare,
      countryOfOrigin: row.countryOfOrigin,
    },
    specs: publicSpecs(row.additionalSpecs),
    images: publicImages,
    variants: variants.map((variant) => toPublicVariant(variant, row, fewLeftAt)),
  };
}

export interface PublicShopRow {
  shopName: string;
  logoKey: string | null;
  businessEmail: string | null;
  businessPhone: string | null;
  whatsappNumber: string | null;
  gstRegistered: boolean;
  gstin: string | null;
  defaultShippingCharge: number;
  codEnabled: boolean;
  codFee: number;
  freeShippingFrom: number | null;
  codMaxOrderTotal: number;
  returnWindowDays: number;
}

export function toPublicShop(row: PublicShopRow, urlFor: PublicUrlFor): PublicShopDto {
  return {
    name: row.shopName,
    logoUrl: row.logoKey ? urlFor(row.logoKey) : null,
    phone: row.businessPhone,
    whatsapp: row.whatsappNumber,
    email: row.businessEmail,
    gstin: row.gstRegistered ? row.gstin : null,
    // Free for every order (no charge): no "free from" amount to show.
    delivery: {
      charge: row.defaultShippingCharge,
      freeFrom: row.defaultShippingCharge > 0 ? row.freeShippingFrom : null,
    },
    cod: { enabled: row.codEnabled, fee: row.codFee, maxOrderTotal: row.codMaxOrderTotal },
    returns: { windowDays: row.returnWindowDays },
  };
}
