"use client";

import { MessageCircle, Minus, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";

import { useCart } from "@/components/store/cart/use-cart";
import { Price } from "@/components/store/price";
import { buttonPrimary, buttonSecondary, eyebrow } from "@/components/store/ui";
import { whatsappHref } from "@/lib/store/format";
import { cn } from "@/lib/utils";
import { PUBLIC_CART_LIMITS } from "@/modules/catalog/catalog.rules";
import type { PublicImageDto, PublicProductDto, PublicVariantDto } from "@/modules/catalog/catalog.types";

import { DeliveryCheck } from "./delivery-check";
import { ProductGallery } from "./product-gallery";
import { RememberViewed } from "./recently-viewed";

function variantLabel(variant: PublicVariantDto): string {
  return variant.name ?? ([variant.color, variant.pattern, variant.design].filter(Boolean).join(" · ") || "Standard");
}

/**
 * The photos to show for a choice: its own when it has some (another colour's photos would only
 * confuse), else the product's general ones (usually its main colour), else every photo.
 */
function photosFor(images: PublicImageDto[], variant: PublicVariantDto | undefined): PublicImageDto[] {
  if (!variant) return images;
  const own = images.filter((image) => image.variantId === variant.id);
  if (own.length > 0) return own;
  const general = images.filter((image) => image.variantId === null);
  return general.length > 0 ? general : images;
}

/** The small photo of a choice: its own first photo, else the product's main one. */
function choiceThumbnail(images: PublicImageDto[], variant: PublicVariantDto): string | null {
  return (images.find((image) => image.variantId === variant.id) ?? images[0])?.thumbnailUrl ?? null;
}

/**
 * The product's photos and, beside them (staying in view on wide screens), what a buyer decides with:
 * the price, the colour, how many, add to cart or buy now, the delivery check, the key facts and the
 * shop's promises.
 */
export function ProductView({
  product,
  whatsapp,
  shopName,
  facts,
  promises,
}: {
  product: PublicProductDto;
  whatsapp: string | null;
  shopName: string;
  /** The few facts that decide a saree (fabric, weave, length, blouse piece). */
  facts: { label: string; value: string }[];
  /** The shop's promises as short lines (cash on delivery, returns). */
  promises: string[];
}) {
  const router = useRouter();
  const cart = useCart();
  const firstAvailable = product.variants.find((variant) => variant.stockStatus !== "SOLD_OUT") ?? product.variants[0];
  const [variantId, setVariantId] = React.useState(firstAvailable?.id);
  const [quantity, setQuantity] = React.useState(1);
  const variant = product.variants.find((entry) => entry.id === variantId) ?? firstAvailable;
  const hasChoices = product.variants.length > 1 || (product.variants[0]?.name ?? null) !== null;
  const soldOut = !variant || variant.stockStatus === "SOLD_OUT";
  const maxQuantity = variant?.stockStatus === "FEW_LEFT" ? 3 : PUBLIC_CART_LIMITS.maxQuantity;
  const photos = photosFor(product.images, variant);

  function addToCart(goToCheckout: boolean) {
    if (!variant || soldOut) return;
    if (!cart.canAdd(variant.id)) {
      toast.error(`Your cart already holds the most it can of this saree (${PUBLIC_CART_LIMITS.maxQuantity}).`);
      return;
    }
    cart.add(variant.id, quantity);
    if (goToCheckout) {
      router.push("/checkout");
      return;
    }
    toast.success("Added to your cart", {
      description: hasChoices ? `${product.name} (${variantLabel(variant)})` : product.name,
      action: { label: "View cart", onClick: () => router.push("/cart") },
    });
  }

  return (
    <div className="grid gap-10 lg:grid-cols-12 lg:gap-x-12">
      <RememberViewed product={product} />
      <div className="min-w-0 lg:col-span-6">
        <ProductGallery key={variant?.id} name={product.name} photos={photos} />
      </div>
      <div className="min-w-0 lg:sticky lg:top-28 lg:col-span-5 lg:col-start-8 lg:self-start">
        <div className="flex flex-col gap-8">
          <div className="flex flex-col gap-4">
            <Link href={`/category/${product.category.slug}`} className={cn(eyebrow, "w-fit hover:underline")}>
              {product.category.name}
            </Link>
            <h1 className="text-[2.15rem] leading-[1.08] text-store-ink sm:text-[2.6rem]">{product.name}</h1>
            {variant ? (
              <div className="flex flex-col gap-1.5">
                <Price price={variant.price} mrp={variant.mrp} discountPercent={variant.discountPercent} size="large" />
                <p className="text-xs text-muted-foreground">Inclusive of all taxes</p>
              </div>
            ) : null}
            {product.shortDescription ? (
              <p className="text-[0.95rem] leading-relaxed text-store-ink-soft">{product.shortDescription}</p>
            ) : null}
          </div>

          {hasChoices ? (
            <fieldset className="flex flex-col gap-4 border-t border-store-hairline pt-6">
              <legend className="mb-4 flex gap-2 text-sm">
                <span className="text-muted-foreground">Colour</span>
                <span className="text-store-ink">{variant ? variantLabel(variant) : ""}</span>
              </legend>
              <div className="flex flex-wrap gap-3">
                {product.variants.map((entry) => {
                  const selected = entry.id === variant?.id;
                  const unavailable = entry.stockStatus === "SOLD_OUT";
                  const thumbnail = choiceThumbnail(product.images, entry);
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      aria-pressed={selected}
                      aria-label={`${variantLabel(entry)}${unavailable ? " (sold out)" : ""}`}
                      title={variantLabel(entry)}
                      onClick={() => {
                        setVariantId(entry.id);
                        setQuantity(1);
                      }}
                      className={cn(
                        "relative block aspect-[2/3] w-14 overflow-hidden bg-store-paper-deep transition-shadow",
                        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon",
                        selected
                          ? "ring-1 ring-store-maroon ring-offset-2 ring-offset-store-paper"
                          : "opacity-80 hover:opacity-100",
                      )}
                    >
                      {thumbnail ? (
                        // eslint-disable-next-line @next/next/no-img-element -- a thumbnail the shop already made
                        <img
                          src={thumbnail}
                          alt=""
                          className={cn(
                            "size-full object-cover object-[50%_20%]",
                            unavailable && "opacity-40 grayscale",
                          )}
                          loading="lazy"
                        />
                      ) : null}
                      {unavailable ? (
                        <span
                          className="absolute top-1/2 left-1/2 h-px w-[140%] -translate-x-1/2 -translate-y-1/2 -rotate-[56deg] bg-store-ink/60"
                          aria-hidden="true"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ) : null}

          {soldOut ? (
            <div className="flex flex-col gap-3 border-t border-store-hairline pt-6 text-sm">
              <p className="font-heading text-xl text-store-ink">
                Sold out{hasChoices ? " in this colour" : ""}, for now.
              </p>
              {whatsapp ? (
                <a
                  href={whatsappHref(whatsapp, `Hello ${shopName}, will "${product.name}" be back in stock?`)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex w-fit items-center gap-2 font-medium text-store-maroon underline underline-offset-4"
                >
                  <MessageCircle className="size-4" aria-hidden="true" />
                  Ask us on WhatsApp when it is back
                </a>
              ) : null}
            </div>
          ) : (
            <div className="flex flex-col gap-3 border-t border-store-hairline pt-6">
              {variant?.stockStatus === "FEW_LEFT" ? (
                <p className="text-sm text-store-maroon">Only a few left.</p>
              ) : null}
              <div className="flex gap-3">
                <div
                  className="flex h-12 shrink-0 items-center border border-store-ink/25"
                  role="group"
                  aria-label="Quantity"
                >
                  <button
                    type="button"
                    onClick={() => setQuantity((value) => Math.max(1, value - 1))}
                    disabled={quantity <= 1}
                    className="flex h-full w-10 items-center justify-center text-store-ink disabled:opacity-30"
                    aria-label="One less"
                  >
                    <Minus className="size-3.5" aria-hidden="true" />
                  </button>
                  <span className="w-7 text-center text-sm tabular-nums" aria-live="polite">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    onClick={() => setQuantity((value) => Math.min(maxQuantity, value + 1))}
                    disabled={quantity >= maxQuantity}
                    className="flex h-full w-10 items-center justify-center text-store-ink disabled:opacity-30"
                    aria-label="One more"
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
                <button type="button" className={cn(buttonPrimary, "flex-1")} onClick={() => addToCart(false)}>
                  Add to cart
                </button>
              </div>
              <button type="button" className={buttonSecondary} onClick={() => addToCart(true)}>
                Buy now
              </button>
            </div>
          )}

          <DeliveryCheck />

          {facts.length > 0 ? (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-store-hairline pt-6">
              {facts.map((fact) => (
                <div key={fact.label} className="flex flex-col gap-1">
                  <dt className="text-xs text-muted-foreground">{fact.label}</dt>
                  <dd className="text-sm text-store-ink">{fact.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}

          {promises.length > 0 ? (
            <ul className="flex flex-col gap-1.5 border-t border-store-hairline pt-6 text-[0.8rem] text-store-ink-soft">
              {promises.map((promise) => (
                <li key={promise}>{promise}</li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </div>
  );
}
