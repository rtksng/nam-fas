/** Types of the demo catalogue's data (catalogue.mjs: plain JavaScript, also read by the photo maker). */

export interface DemoVariant {
  /** The colour's shown name, e.g. "Emerald Green". */
  name: string;
  /** One of the shop's colour words (the colour filter). */
  color: string;
  /** Added to the saree's SKU: DEMO-KAN-001-GRN. */
  skuSuffix: string;
  openingStock: number;
  /** What this colourway looks like (the photo prompt). */
  look: string;
}

export interface DemoSaree {
  sku: string;
  category: string;
  name: string;
  shortDescription: string;
  description: string;
  fabric: string;
  sareeType: string;
  color: string;
  pattern: string;
  design: string;
  weavingType: string;
  borderType: string;
  palluDesign: string;
  workType: string;
  occasions: string[];
  sareeLengthCm: number;
  sareeWidthCm: number;
  hasBlousePiece: boolean;
  blousePieceDetails: string | null;
  washCare: string;
  weightGrams: number;
  packageLengthCm: number;
  packageWidthCm: number;
  packageHeightCm: number;
  additionalSpecs: { label: string; value: string }[];
  tags: string[];
  /** Paise. */
  pricing: {
    costPrice: number;
    mrp: number;
    sellingPrice: number;
    discountType: "NONE" | "PERCENTAGE" | "FIXED";
    discountValue: number;
    taxRateBps: number;
    hsnCode: string;
  };
  isFeatured: boolean;
  openingStock: number;
  /** How many days ago it was "added". */
  ageDays: number;
  /** What it looks like (the photo prompt). */
  look: string;
  /** The shown name of its own colour, when it comes in more colours. */
  baseVariantName?: string;
  variants?: DemoVariant[];
}

export interface DemoCategory {
  slug: string;
  name: string;
  description: string;
  /** The saree whose photo shows the category. */
  coverSku: string;
}

export const DEMO_SKU_PREFIX: string;
export const CATEGORIES: DemoCategory[];
export const SAREES: DemoSaree[];
