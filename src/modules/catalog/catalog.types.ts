/**
 * What the public catalog API answers (client-safe). Every object is built by an allow-list mapper
 * (catalog.mappers.ts): never a cost price, a stock count, a product code, a SKU or anything archived.
 * Money is integer paise; prices include GST.
 */
import type { StockStatus } from "./catalog.rules";

export interface PublicImageDto {
  url: string;
  thumbnailUrl: string;
  altText: string;
  width: number;
  height: number;
  /** The variant this photo shows, or null for the product as a whole. */
  variantId: string | null;
}

export interface PublicCategoryRefDto {
  name: string;
  slug: string;
}

export interface PublicCategoryDto extends PublicCategoryRefDto {
  description: string | null;
  imageUrl: string | null;
  thumbnailUrl: string | null;
  /** Products the website shows in it. */
  productCount: number;
}

export interface PublicProductCardDto {
  name: string;
  slug: string;
  category: PublicCategoryRefDto;
  /** The lowest price over the variants. */
  price: number;
  /** The highest price when the variants differ (show "from ₹price"), else null. */
  priceMax: number | null;
  mrp: number;
  /** Off the MRP, at the lowest price (0 = no discount). */
  discountPercent: number;
  image: PublicImageDto | null;
  /** The second photo, shown when a pointer rests on the card (null when there is one photo). */
  hoverImage: PublicImageDto | null;
  stockStatus: StockStatus;
  isFeatured: boolean;
  /** Added in the last NEW_FOR_DAYS days. */
  isNew: boolean;
  /** The colours it comes in, when it has colour choices (at most MAX_CARD_COLORS), else []. */
  colors: string[];
}

export interface PublicVariantDto {
  /** What the cart sends back. */
  id: string;
  /** null for a product without choices (its one internal variant). */
  name: string | null;
  color: string | null;
  pattern: string | null;
  design: string | null;
  price: number;
  mrp: number;
  discountPercent: number;
  stockStatus: StockStatus;
}

export interface PublicSpecDto {
  label: string;
  value: string;
}

export interface PublicProductDto extends PublicProductCardDto {
  shortDescription: string | null;
  description: string | null;
  attributes: {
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
    lengthCm: number | null;
    widthCm: number | null;
    hasBlousePiece: boolean;
    blousePieceDetails: string | null;
    washCare: string | null;
    countryOfOrigin: string;
  };
  specs: PublicSpecDto[];
  images: PublicImageDto[];
  variants: PublicVariantDto[];
}

export interface PublicShopDto {
  name: string;
  logoUrl: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  /** Only when the shop is GST-registered. */
  gstin: string | null;
  delivery: {
    /** The delivery charge of an order (paise). */
    charge: number;
    /**
     * Orders whose goods come to at least this much are delivered free; null = no such amount (never, or
     * always free: `charge` 0).
     */
    freeFrom: number | null;
  };
  cod: {
    enabled: boolean;
    fee: number;
    maxOrderTotal: number;
  };
  returns: {
    /** Days after delivery in which a return can be asked for. */
    windowDays: number;
  };
}

/** A slide of the home page slideshow. */
export interface PublicHomeBannerDto {
  title: string;
  subtitle: string | null;
  imageUrl: string;
  /** A page of the shop ("/..."). */
  linkUrl: string;
  buttonLabel: string;
}

export interface PublicFilterValueDto {
  value: string;
  /** Products the website shows with it. */
  count: number;
}

export interface PublicFiltersDto {
  fabrics: PublicFilterValueDto[];
  colors: PublicFilterValueDto[];
  sareeTypes: PublicFilterValueDto[];
  occasions: PublicFilterValueDto[];
  /** The lowest and highest product price, or null when nothing is shown. */
  price: { min: number; max: number } | null;
}

export interface DeliveryCheckDto {
  pincode: string;
  deliverable: boolean;
  /** The delivery charge of an order (paise). */
  deliveryCharge: number;
  /** Orders whose goods come to at least this much are delivered free; null = never. */
  freeDeliveryFrom: number | null;
  cod: {
    available: boolean;
    fee: number;
    maxOrderTotal: number;
  };
}

/** Why a cart line cannot be bought as it is. */
export type CartLineProblem = "UNAVAILABLE" | "SOLD_OUT" | "NOT_ENOUGH_STOCK";

export interface CartQuoteLineDto {
  variantId: string;
  /** null when the item is no longer sold. */
  productName: string | null;
  variantName: string | null;
  slug: string | null;
  thumbnailUrl: string | null;
  quantity: number;
  unitMrp: number | null;
  unitPrice: number | null;
  /** The line's amount in the totals (0 for a line with a problem: it is left out). */
  lineTotal: number;
  stockStatus: StockStatus | null;
  problem: CartLineProblem | null;
  message: string | null;
}

export interface CartQuoteDto {
  lines: CartQuoteLineDto[];
  paymentMode: "PREPAID" | "COD";
  totals: {
    /** The items at their prices. */
    items: number;
    /** What the customer saves against the MRP. */
    savings: number;
    delivery: number;
    codFee: number;
    total: number;
  };
  cod: {
    available: boolean;
    /** Why cash on delivery cannot be chosen, or null. */
    reason: string | null;
  };
  /** True when every line can be bought as it is (and, for COD, cash on delivery is available). */
  canCheckout: boolean;
}
