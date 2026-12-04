import Link from "next/link";

import { isLightSwatch, swatchColor } from "@/lib/store/colors";
import { cn } from "@/lib/utils";
import { MAX_CARD_COLORS } from "@/modules/catalog/catalog.rules";
import type { PublicProductCardDto } from "@/modules/catalog/catalog.types";

import { Price } from "./price";
import { StoreImage } from "./store-image";

/** Widths a card photo shows at: 2 cards a row on phones, 3 on tablets, 4 on wide screens. */
export const CARD_SIZES = "(min-width: 1280px) 22vw, (min-width: 768px) 31vw, 48vw";

/** Small round swatches of the colours a saree comes in, with how many. */
export function ColorDots({ colors, tone = "light" }: { colors: string[]; tone?: "light" | "dark" }) {
  if (colors.length === 0) return null;
  return (
    <div className="flex items-center gap-2">
      <ul className="flex items-center gap-1" aria-hidden="true">
        {colors.slice(0, MAX_CARD_COLORS).map((color) => {
          const hex = swatchColor(color);
          return (
            <li key={color}>
              <span
                className={cn(
                  "block size-2.5 rounded-full",
                  (!hex || isLightSwatch(hex)) && "ring-1 ring-store-ink/20 ring-inset",
                  !hex && "bg-[repeating-linear-gradient(45deg,#cbbfae_0_2px,#f4efe6_2px_4px)]",
                )}
                style={hex ? { backgroundColor: hex } : undefined}
              />
            </li>
          );
        })}
      </ul>
      <span className={cn("text-xs", tone === "dark" ? "text-store-paper/65" : "text-muted-foreground")}>
        {colors.length} colours<span className="sr-only">: {colors.join(", ")}</span>
      </span>
    </div>
  );
}

/** One word about the saree, at most: sold out, last few, or new. */
function statusOf(product: PublicProductCardDto): { label: string; className: string } | null {
  if (product.stockStatus === "SOLD_OUT") return { label: "Sold out", className: "text-muted-foreground" };
  if (product.stockStatus === "FEW_LEFT") return { label: "Last few", className: "text-store-maroon" };
  if (product.isNew) return { label: "New", className: "text-store-brass-ink" };
  return null;
}

export function ProductCard({
  product,
  preload = false,
  sizes = CARD_SIZES,
  tone = "light",
}: {
  product: PublicProductCardDto;
  preload?: boolean;
  sizes?: string;
  /** On a dark section: light text. */
  tone?: "light" | "dark";
}) {
  const soldOut = product.stockStatus === "SOLD_OUT";
  const status = statusOf(product);
  const dark = tone === "dark";
  return (
    // The whole card is the link (its name stretches over it), so the keyboard outline goes round the card:
    // maroon on the page, brass on a dark section (maroon would not show on ink).
    <article
      className={cn(
        "group relative flex flex-col has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-4",
        dark ? "has-[a:focus-visible]:outline-store-brass" : "has-[a:focus-visible]:outline-store-maroon",
      )}
    >
      <div className={cn("relative aspect-[2/3] overflow-hidden", dark ? "bg-white/5" : "bg-store-paper-deep")}>
        {product.image ? (
          <>
            <StoreImage
              src={product.image.url}
              alt={product.image.altText || product.name}
              sizes={sizes}
              preload={preload}
              className={cn(
                "object-[50%_20%] transition duration-700 ease-out",
                product.hoverImage && "group-hover:opacity-0",
                soldOut && "opacity-75 grayscale-[35%]",
              )}
            />
            {product.hoverImage ? (
              <StoreImage
                src={product.hoverImage.url}
                alt=""
                sizes={sizes}
                className="opacity-0 transition duration-700 ease-out group-hover:opacity-100"
              />
            ) : null}
          </>
        ) : (
          <div className="flex size-full items-center justify-center p-6 text-center font-heading text-xl text-store-ink-soft">
            {product.name}
          </div>
        )}
      </div>
      <div className="flex flex-col gap-1.5 pt-3.5">
        {status ? (
          <p
            className={cn(
              "text-[0.68rem] font-medium tracking-[0.16em] uppercase",
              // On a dark section every status word is brass (maroon would not show on ink).
              dark ? "text-store-brass" : status.className,
            )}
          >
            {status.label}
          </p>
        ) : null}
        {/* The full name, never cut short (it must survive narrow screens and larger text spacing). */}
        <h3
          className={cn(
            "font-sans text-[0.9rem] leading-snug font-normal",
            dark ? "text-store-paper" : "text-store-ink",
          )}
        >
          {/* At least 24 px tall itself (2.5.8), even where the sticky filter bar sits over the card. */}
          <Link
            href={`/sarees/${product.slug}`}
            className="store-focus-parent block min-h-6 py-0.5 after:absolute after:inset-0 focus-visible:outline-none"
          >
            {product.name}
          </Link>
        </h3>
        <Price
          price={product.price}
          priceMax={product.priceMax}
          mrp={product.mrp}
          discountPercent={product.discountPercent}
          tone={tone}
        />
        <ColorDots colors={product.colors} tone={tone} />
      </div>
    </article>
  );
}

/** A grid of product cards (the first row's photos load at once). */
export function ProductGrid({
  products,
  preloadFirst = 0,
}: {
  products: PublicProductCardDto[];
  preloadFirst?: number;
}) {
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-12 sm:gap-x-6 md:grid-cols-3 xl:grid-cols-4 xl:gap-x-8">
      {products.map((product, index) => (
        <li key={product.slug}>
          <ProductCard product={product} preload={index < preloadFirst} />
        </li>
      ))}
    </ul>
  );
}
