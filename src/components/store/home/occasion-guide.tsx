"use client";

import { ArrowRight } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { ProductCard } from "@/components/store/product-card";
import { eyebrow, textLink } from "@/components/store/ui";
import { cn } from "@/lib/utils";
import type { PublicProductCardDto } from "@/modules/catalog/catalog.types";

export interface OccasionEntry {
  name: string;
  /** "The wedding week" or "Every celebration". */
  group: string;
  count: number;
  note: string;
  href: string;
  picks: PublicProductCardDto[];
}

/**
 * Shop by occasion as a guide through the wedding week and the year's celebrations: the occasions in the
 * order they happen (tabs: arrow keys move between them), and for the chosen one a line of advice and
 * three sarees to wear.
 */
export function OccasionGuide({ entries }: { entries: OccasionEntry[] }) {
  const [active, setActive] = React.useState(0);
  const tabs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const current = entries[active] ?? entries[0];
  if (!current) return null;

  const choose = (index: number) => {
    const next = (index + entries.length) % entries.length;
    setActive(next);
    tabs.current[next]?.focus();
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowRight") {
      event.preventDefault();
      choose(active + 1);
    } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
      event.preventDefault();
      choose(active - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      choose(0);
    } else if (event.key === "End") {
      event.preventDefault();
      choose(entries.length - 1);
    }
  };

  const groups = [...new Set(entries.map((entry) => entry.group))];

  return (
    <div className="grid gap-10 lg:grid-cols-12 lg:gap-16">
      {/* min-w-0: the rows that scroll sideways must not widen the grid (and the page) on phones. */}
      <div className="min-w-0 lg:col-span-4">
        <div
          role="tablist"
          aria-label="Occasions"
          aria-orientation="vertical"
          onKeyDown={onKeyDown}
          className="store-no-scrollbar -mx-5 flex gap-7 overflow-x-auto px-5 sm:-mx-8 sm:px-8 lg:mx-0 lg:flex-col lg:gap-9 lg:overflow-visible lg:px-0"
        >
          {groups.map((group) => (
            <div key={group} className="flex shrink-0 gap-6 lg:flex-col lg:gap-3">
              <p className={cn(eyebrow, "hidden lg:block")} aria-hidden="true">
                {group}
              </p>
              <div className="flex gap-6 lg:flex-col lg:gap-0">
                {entries.map((entry, index) =>
                  entry.group === group ? (
                    <button
                      key={entry.name}
                      ref={(element) => {
                        tabs.current[index] = element;
                      }}
                      type="button"
                      role="tab"
                      id={`occasion-tab-${index}`}
                      aria-selected={index === active}
                      aria-controls="occasion-panel"
                      tabIndex={index === active ? 0 : -1}
                      onClick={() => setActive(index)}
                      className={cn(
                        "group flex shrink-0 items-center py-1 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-store-maroon lg:py-1.5",
                        index === active ? "text-store-ink" : "text-store-ink/55 hover:text-store-ink/80",
                      )}
                    >
                      <span
                        className={cn(
                          "hidden h-px bg-store-maroon transition-all duration-500 lg:block",
                          index === active ? "mr-3 w-8" : "mr-0 w-0",
                        )}
                        aria-hidden="true"
                      />
                      <span className="font-heading text-[1.65rem] leading-none whitespace-nowrap lg:text-[2.1rem]">
                        {entry.name}
                      </span>
                    </button>
                  ) : null,
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div
        id="occasion-panel"
        role="tabpanel"
        aria-labelledby={`occasion-tab-${active}`}
        className="flex min-w-0 flex-col gap-8 lg:col-span-8"
      >
        <div
          key={current.name}
          className="flex flex-col gap-4 border-b border-store-hairline pb-6 sm:flex-row sm:items-end sm:justify-between motion-safe:animate-[store-rise_500ms_ease-out]"
        >
          <div className="flex flex-col gap-2">
            <p className={eyebrow}>
              {current.group} · {current.count} {current.count === 1 ? "saree" : "sarees"}
            </p>
            <p className="max-w-lg font-heading text-2xl leading-snug text-store-ink italic sm:text-[1.75rem]">
              {current.note}
            </p>
          </div>
          <Link href={current.href} className={cn(textLink, "shrink-0")}>
            Shop {current.name.toLowerCase()} sarees
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </Link>
        </div>
        <ul
          key={`${current.name}-picks`}
          className="store-no-scrollbar -mx-5 flex scroll-px-5 snap-x gap-4 overflow-x-auto px-5 sm:mx-0 sm:grid sm:scroll-px-0 sm:grid-cols-3 sm:gap-6 sm:overflow-visible sm:px-0 motion-safe:animate-[store-fade_600ms_ease-out]"
        >
          {current.picks.map((product) => (
            <li key={product.slug} className="w-[62%] shrink-0 snap-start sm:w-auto">
              <ProductCard product={product} sizes="(min-width: 1024px) 20vw, (min-width: 640px) 31vw, 62vw" />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
