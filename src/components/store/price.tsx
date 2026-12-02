import { formatPrice } from "@/lib/store/format";
import { cn } from "@/lib/utils";

/**
 * A price as the catalog gives it (paise): the price first, then the MRP struck through and the saving
 * in the shop's maroon, quietly ("−10%").
 */
export function Price({
  price,
  mrp,
  discountPercent,
  priceMax = null,
  size = "default",
  tone = "light",
  className,
}: {
  price: number;
  mrp: number;
  discountPercent: number;
  /** The highest price when the choices differ: shows "from" the lowest. */
  priceMax?: number | null;
  size?: "default" | "large";
  /** On a dark section: light text. */
  tone?: "light" | "dark";
  className?: string;
}) {
  const reduced = discountPercent > 0 && mrp > price;
  const large = size === "large";
  const dark = tone === "dark";
  return (
    <p className={cn("flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5", className)}>
      <span
        className={cn(
          "tabular-nums",
          dark ? "text-store-paper" : "text-store-ink",
          large ? "text-xl font-medium" : "text-sm font-medium",
        )}
      >
        {priceMax !== null && priceMax > price ? (
          <span className={cn("font-normal", dark ? "text-store-paper/65" : "text-muted-foreground")}>from </span>
        ) : null}
        {formatPrice(price)}
      </span>
      {reduced ? (
        <>
          <span
            className={cn(
              "line-through decoration-1 tabular-nums",
              dark ? "text-store-paper/55" : "text-muted-foreground",
              large ? "text-base" : "text-[0.8rem]",
            )}
          >
            <span className="sr-only">MRP </span>
            {formatPrice(mrp)}
          </span>
          <span
            className={cn(
              "tabular-nums",
              dark ? "text-store-brass" : "text-store-maroon",
              large ? "text-base" : "text-[0.8rem]",
            )}
          >
            <span className="sr-only">You save </span>−{discountPercent}%
          </span>
        </>
      ) : null}
    </p>
  );
}
