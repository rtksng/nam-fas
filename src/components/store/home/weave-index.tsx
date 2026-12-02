"use client";

import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { StoreImage } from "@/components/store/store-image";
import { cn } from "@/lib/utils";

export interface WeaveEntry {
  href: string;
  name: string;
  line: string | null;
  count: number;
  imageUrl: string | null;
}

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * The collections as a numbered index: name in the display serif, where it is woven, how many. On wide
 * screens a large photo beside the list follows the row under the pointer or the keyboard; on phones
 * each row carries its own small photo.
 */
export function WeaveIndex({ entries }: { entries: WeaveEntry[] }) {
  // The photo shown: the first collection that has one, then the last one pointed at that has one (a
  // collection without a photo highlights its row and leaves the photo as it is).
  const firstWithPhoto = Math.max(
    0,
    entries.findIndex((entry) => entry.imageUrl),
  );
  const [active, setActive] = React.useState(firstWithPhoto);
  const [pictured, setPictured] = React.useState(firstWithPhoto);
  // Photos load only once their row has been pointed at (the first shows at once).
  const [seen, setSeen] = React.useState<ReadonlySet<number>>(() => new Set([firstWithPhoto]));
  const show = (index: number) => {
    setActive(index);
    if (!entries[index]?.imageUrl) return;
    setPictured(index);
    setSeen((current) => (current.has(index) ? current : new Set(current).add(index)));
  };
  const shown = entries[pictured] ?? entries[0];
  return (
    <div className="grid gap-12 lg:grid-cols-12 lg:gap-16">
      <ol className="min-w-0 border-t border-store-hairline lg:col-span-7">
        {entries.map((entry, index) => (
          <li key={entry.href} className="border-b border-store-hairline">
            <Link
              href={entry.href}
              onPointerEnter={() => show(index)}
              onFocus={() => show(index)}
              className="group grid grid-cols-[3.5rem_1fr_auto] items-center gap-4 py-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon sm:grid-cols-[2.5rem_1fr_auto] sm:gap-6 sm:py-5"
            >
              <span className="relative block aspect-[3/4] overflow-hidden bg-store-paper-deep sm:hidden">
                {entry.imageUrl ? (
                  <StoreImage src={entry.imageUrl} alt="" sizes="56px" className="object-[50%_20%]" />
                ) : null}
              </span>
              <span className="hidden text-xs text-muted-foreground tabular-nums sm:block">{pad(index + 1)}</span>
              <span className="flex min-w-0 flex-col gap-1">
                <span
                  className={cn(
                    "font-heading text-[1.7rem] leading-none text-store-ink transition-[color,transform] duration-300 sm:text-[2.35rem]",
                    "group-hover:translate-x-1 group-hover:text-store-maroon",
                    index === active && "lg:text-store-maroon",
                  )}
                >
                  {entry.name}
                </span>
                {entry.line ? <span className="text-[0.8rem] text-muted-foreground">{entry.line}</span> : null}
              </span>
              <span className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
                <span>
                  {entry.count}
                  <span className="sr-only"> {entry.count === 1 ? "saree" : "sarees"}</span>
                </span>
                <ArrowUpRight
                  className="size-4 text-store-ink opacity-0 transition-opacity group-hover:opacity-100"
                  aria-hidden="true"
                />
              </span>
            </Link>
          </li>
        ))}
      </ol>
      <div className="hidden lg:col-span-5 lg:block">
        <div className="sticky top-28 flex flex-col gap-4">
          <div className="relative aspect-[4/5] overflow-hidden bg-store-paper-deep">
            {entries.map((entry, index) =>
              entry.imageUrl && seen.has(index) ? (
                <StoreImage
                  key={entry.href}
                  src={entry.imageUrl}
                  alt=""
                  sizes="36vw"
                  className={cn(
                    "object-[50%_18%] transition-opacity duration-700 ease-out",
                    index === pictured ? "opacity-100" : "opacity-0",
                  )}
                />
              ) : null,
            )}
          </div>
          {shown ? (
            <p className="flex items-baseline justify-between gap-4 text-sm">
              <span className="font-heading text-xl text-store-ink">{shown.name}</span>
              <span className="text-muted-foreground">{shown.count} sarees</span>
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
