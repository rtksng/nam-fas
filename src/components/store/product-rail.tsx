"use client";

import { ArrowLeft, ArrowRight } from "lucide-react";
import * as React from "react";

import { cn } from "@/lib/utils";

/**
 * A row of cards that scrolls sideways (a swipe on phones). Under it: a hairline that shows how far along
 * the row is, and two arrow buttons; both stay hidden while everything fits.
 */
export function Rail({
  label,
  children,
  className,
  tone = "light",
}: {
  /** What the row holds, for screen readers ("New in"). */
  label: string;
  children: React.ReactNode;
  className?: string;
  /** On a dark section: light controls. */
  tone?: "light" | "dark";
}) {
  const listRef = React.useRef<HTMLUListElement>(null);
  const [view, setView] = React.useState({ start: 0, size: 1, scrollable: false });

  const update = React.useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const total = Math.max(1, list.scrollWidth);
    setView({
      start: list.scrollLeft / total,
      size: list.clientWidth / total,
      scrollable: list.scrollWidth > list.clientWidth + 4,
    });
  }, []);

  React.useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    // Called once at once (the first observation), then whenever the row's size changes.
    const observer = new ResizeObserver(update);
    observer.observe(list);
    return () => observer.disconnect();
  }, [update]);

  const scroll = (direction: 1 | -1) => {
    const list = listRef.current;
    if (!list) return;
    list.scrollBy({ left: direction * list.clientWidth * 0.8, behavior: "smooth" });
  };

  const dark = tone === "dark";
  const arrow = cn(
    "flex size-10 items-center justify-center border transition-colors disabled:pointer-events-none disabled:opacity-30",
    "focus-visible:outline-2 focus-visible:outline-offset-2",
    dark
      ? "border-store-paper/30 text-store-paper hover:border-store-paper focus-visible:outline-store-brass"
      : "border-store-hairline text-store-ink hover:border-store-ink focus-visible:outline-store-maroon",
  );
  const atStart = view.start <= 0.001;
  const atEnd = view.start + view.size >= 0.999;

  return (
    // min-w-0: in a grid or flex row, the row's width must come from the layout, not from its cards.
    <div className={cn("flex min-w-0 flex-col gap-6", className)}>
      <ul
        ref={listRef}
        onScroll={update}
        aria-label={label}
        className="store-no-scrollbar -mx-5 flex scroll-px-5 snap-x snap-mandatory gap-4 overflow-x-auto scroll-smooth px-5 sm:-mx-8 sm:scroll-px-8 sm:gap-6 sm:px-8 lg:mx-0 lg:scroll-px-0 lg:px-0"
      >
        {children}
      </ul>
      {view.scrollable ? (
        <div className="flex items-center gap-6">
          <div
            className={cn("relative h-px flex-1", dark ? "bg-store-paper/20" : "bg-store-hairline")}
            aria-hidden="true"
          >
            <span
              className={cn(
                "absolute inset-y-0 transition-[left] duration-300",
                dark ? "bg-store-paper" : "bg-store-ink",
              )}
              style={{ left: `${view.start * 100}%`, width: `${view.size * 100}%` }}
            />
          </div>
          <div className="hidden gap-2 md:flex">
            <button
              type="button"
              className={arrow}
              onClick={() => scroll(-1)}
              disabled={atStart}
              aria-label="Scroll back"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
            </button>
            <button type="button" className={arrow} onClick={() => scroll(1)} disabled={atEnd} aria-label="Scroll on">
              <ArrowRight className="size-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** One item of a rail: a fixed share of the row's width, snapping into place. */
export function RailItem({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <li className={cn("w-[44%] shrink-0 snap-start sm:w-[30%] lg:w-[22.5%] 2xl:w-[18.5%]", className)}>{children}</li>
  );
}
