"use client";

import { ArrowLeft, ArrowRight } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { StoreImage } from "@/components/store/store-image";
import { buttonPrimary, eyebrow } from "@/components/store/ui";
import { cn } from "@/lib/utils";
import type { PublicHomeBannerDto } from "@/modules/catalog/catalog.types";

/** Seconds a slide shows before the next. */
const SLIDE_SECONDS = 7;

const pad = (value: number) => String(value).padStart(2, "0");

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * The home page's opening: the owner's banners as an editorial spread (the words on the left, the
 * picture on the right; on phones the picture first). It moves on slowly by itself (never when motion is
 * reduced; it waits while a pointer or the keyboard is on it), with a counter, a thin progress line and
 * two arrows.
 */
export function Hero({ banners }: { banners: PublicHomeBannerDto[] }) {
  const [index, setIndex] = React.useState(0);
  const [holding, setHolding] = React.useState(false);
  const count = banners.length;

  React.useEffect(() => {
    if (count < 2 || holding || prefersReducedMotion()) return;
    const timer = window.setTimeout(() => setIndex((value) => (value + 1) % count), SLIDE_SECONDS * 1000);
    return () => window.clearTimeout(timer);
  }, [count, holding, index]);

  if (count === 0) return null;
  const go = (step: number) => setIndex((value) => (value + step + count) % count);

  return (
    <section
      aria-roledescription="carousel"
      aria-label="In the shop now"
      className="border-b border-store-hairline"
      onPointerEnter={() => setHolding(true)}
      onPointerLeave={() => setHolding(false)}
      onFocus={() => setHolding(true)}
      onBlur={() => setHolding(false)}
    >
      <div className="grid lg:min-h-[min(80svh,46rem)] lg:grid-cols-12">
        {/* The picture: first on phones, the right seven columns on wide screens, to the window's edge. */}
        <div className="relative aspect-[4/5] overflow-hidden bg-store-paper-deep sm:aspect-[16/10] lg:order-2 lg:col-span-7 lg:aspect-auto">
          {banners.map((banner, slide) => (
            <div
              key={`${banner.imageUrl}-${slide}`}
              className={cn(
                "absolute inset-0 transition-opacity duration-[1200ms] ease-out",
                slide === index ? "opacity-100" : "opacity-0",
              )}
              aria-hidden="true"
            >
              <StoreImage
                src={banner.imageUrl}
                alt=""
                sizes="(min-width: 1024px) 58vw, 100vw"
                preload={slide === 0}
                className="object-[72%_center]"
              />
            </div>
          ))}
        </div>

        {/* The words. */}
        <div className="flex flex-col justify-between gap-10 px-5 pt-9 pb-8 sm:px-8 lg:order-1 lg:col-span-5 lg:py-14 lg:pr-14 lg:pl-14 xl:pl-[max(3.5rem,calc((100vw-90rem)/2+3.5rem))]">
          {/*
            Every slide's words share one place (a single grid cell), the hidden ones still taking their
            room: the hero keeps the height of the tallest slide and never jumps when the slide changes.
          */}
          <div className="grid flex-1 items-start lg:items-center">
            {banners.map((banner, slide) => (
              <div
                key={`${banner.imageUrl}-${slide}-words`}
                role="group"
                aria-roledescription="slide"
                aria-label={`${slide + 1} of ${count}`}
                aria-hidden={slide !== index}
                inert={slide !== index}
                className={cn(
                  "col-start-1 row-start-1 flex flex-col gap-6 transition-[opacity,transform] ease-out",
                  // The leaving words go quickly, then the new ones rise into place: never two at once.
                  slide === index
                    ? "translate-y-0 opacity-100 delay-200 duration-700"
                    : "pointer-events-none translate-y-2 opacity-0 duration-200",
                )}
              >
                <p className={eyebrow}>
                  {pad(slide + 1)} <span className="text-store-hairline">/</span> {pad(count)}
                </p>
                <h2 className="max-w-[12ch] text-[2.75rem] leading-[1.04] text-store-ink sm:text-6xl xl:text-[4.4rem]">
                  {banner.title}
                </h2>
                {banner.subtitle ? (
                  <p className="max-w-sm text-base leading-relaxed text-store-ink-soft">{banner.subtitle}</p>
                ) : null}
                <div>
                  <Link href={banner.linkUrl} className={buttonPrimary}>
                    {banner.buttonLabel}
                    <ArrowRight className="size-4" aria-hidden="true" />
                  </Link>
                </div>
              </div>
            ))}
          </div>

          {count > 1 ? (
            <div className="flex items-center gap-5">
              <div className="relative h-px flex-1 overflow-hidden bg-store-hairline" aria-hidden="true">
                <span
                  key={`${index}-${holding}`}
                  className={cn(
                    "absolute inset-y-0 left-0 w-full origin-left bg-store-maroon",
                    holding
                      ? "scale-x-0"
                      : "motion-safe:animate-[store-progress_linear_forwards] motion-reduce:scale-x-0",
                  )}
                  style={{ animationDuration: `${SLIDE_SECONDS}s` }}
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => go(-1)}
                  className="flex size-10 items-center justify-center border border-store-hairline text-store-ink transition-colors hover:border-store-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon"
                  aria-label="Previous"
                >
                  <ArrowLeft className="size-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => go(1)}
                  className="flex size-10 items-center justify-center border border-store-hairline text-store-ink transition-colors hover:border-store-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon"
                  aria-label="Next"
                >
                  <ArrowRight className="size-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
