"use client";

import { ArrowLeft, ArrowRight, X } from "lucide-react";
import * as React from "react";

import { StoreImage } from "@/components/store/store-image";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { PublicImageDto } from "@/modules/catalog/catalog.types";

const square =
  "flex size-11 items-center justify-center bg-store-surface/90 text-store-ink backdrop-blur-sm transition-colors hover:bg-store-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon";

/** Full-screen photos: arrows, the keyboard (← →) and a counter. Closing puts focus back on the photo it opened from. */
function PhotoViewer({
  name,
  photos,
  index,
  onIndex,
  onClose,
  returnFocus,
}: {
  name: string;
  photos: PublicImageDto[];
  index: number | null;
  onIndex: (index: number) => void;
  onClose: () => void;
  returnFocus: React.RefObject<HTMLElement | null>;
}) {
  const current = index === null ? null : photos[index];
  const move = (step: number) => {
    if (index !== null) onIndex((index + step + photos.length) % photos.length);
  };
  return (
    <Dialog open={index !== null} onOpenChange={(value) => (value ? undefined : onClose())}>
      <DialogContent
        showCloseButton={false}
        className="store-root h-[100svh] max-h-none w-screen max-w-none rounded-none border-0 bg-store-paper p-0 sm:max-w-none"
        onCloseAutoFocus={(event) => {
          // Opened by a photo, not by a dialog trigger: give the keyboard back to that photo.
          event.preventDefault();
          returnFocus.current?.focus();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowRight") move(1);
          if (event.key === "ArrowLeft") move(-1);
        }}
      >
        <DialogTitle className="sr-only">{name}: photos</DialogTitle>
        <DialogDescription className="sr-only">
          Photo {index === null ? 0 : index + 1} of {photos.length}. The arrow keys show the others.
        </DialogDescription>
        {current ? (
          <div className="relative size-full">
            <StoreImage
              key={current.url}
              src={current.url}
              alt={current.altText || name}
              sizes="100vw"
              className="object-contain"
            />
          </div>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          className={cn(square, "absolute top-4 right-4")}
          aria-label="Close the photos"
        >
          <X className="size-5" aria-hidden="true" />
        </button>
        {photos.length > 1 ? (
          <div className="absolute inset-x-0 bottom-5 flex items-center justify-center gap-3">
            <button type="button" onClick={() => move(-1)} className={square} aria-label="Previous photo">
              <ArrowLeft className="size-4" aria-hidden="true" />
            </button>
            <p className="flex h-11 min-w-16 items-center justify-center bg-store-surface/90 px-3 text-xs text-store-ink tabular-nums backdrop-blur-sm">
              {(index ?? 0) + 1} / {photos.length}
            </p>
            <button type="button" onClick={() => move(1)} className={square} aria-label="Next photo">
              <ArrowRight className="size-4" aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * A product's photos. Wide screens: the chosen photo large, the others as a strip of small ones beside
 * it. Phones: one photo at a time, swiped, with a counter. Any large photo opens full screen.
 */
export function ProductGallery({ name, photos }: { name: string; photos: PublicImageDto[] }) {
  const [current, setCurrent] = React.useState(0);
  const [viewing, setViewing] = React.useState<number | null>(null);
  const [slide, setSlide] = React.useState(0);
  /** The photo the full-screen view was opened from. */
  const opener = React.useRef<HTMLElement | null>(null);
  const view = (index: number, from: HTMLElement) => {
    opener.current = from;
    setViewing(index);
  };

  if (photos.length === 0) {
    return (
      <div className="flex aspect-[2/3] items-center justify-center bg-store-paper-deep p-10 text-center font-heading text-3xl text-store-ink-soft">
        {name}
      </div>
    );
  }
  const main = photos[Math.min(current, photos.length - 1)]!;

  return (
    <div>
      {/* Phones and tablets: swipe through, a counter in the corner. */}
      <div className="relative -mx-5 sm:-mx-8 lg:hidden">
        <ul
          className="store-no-scrollbar flex snap-x snap-mandatory overflow-x-auto"
          aria-label="Photos"
          onScroll={(event) => {
            const row = event.currentTarget;
            setSlide(Math.round(row.scrollLeft / Math.max(1, row.clientWidth)));
          }}
        >
          {photos.map((photo, index) => (
            <li key={photo.url} className="w-full shrink-0 snap-center sm:w-[64%]">
              <button
                type="button"
                onClick={(event) => view(index, event.currentTarget)}
                className="relative block aspect-[2/3] w-full bg-store-paper-deep"
                aria-label={`Open photo ${index + 1} of ${photos.length}`}
              >
                <StoreImage
                  src={photo.url}
                  alt={photo.altText || name}
                  sizes="(min-width: 640px) 64vw, 100vw"
                  preload={index === 0}
                  className="object-[50%_20%]"
                />
              </button>
            </li>
          ))}
        </ul>
        {photos.length > 1 ? (
          <p
            className="pointer-events-none absolute right-4 bottom-4 bg-store-surface/90 px-2.5 py-1 text-xs text-store-ink tabular-nums backdrop-blur-sm sm:right-6"
            aria-hidden="true"
          >
            {slide + 1} / {photos.length}
          </p>
        ) : null}
      </div>

      {/* Wide screens: a strip of small photos, the chosen one large. */}
      <div className={cn("hidden gap-4 lg:grid", photos.length > 1 ? "grid-cols-[4.5rem_1fr]" : "grid-cols-1")}>
        {photos.length > 1 ? (
          <ul className="flex flex-col gap-3" aria-label="Photos">
            {photos.map((photo, index) => (
              <li key={photo.url}>
                <button
                  type="button"
                  onClick={() => setCurrent(index)}
                  aria-label={`Show photo ${index + 1} of ${photos.length}`}
                  aria-current={index === current ? "true" : undefined}
                  className={cn(
                    "relative block aspect-[2/3] w-full overflow-hidden bg-store-paper-deep transition-opacity",
                    index === current
                      ? "ring-1 ring-store-maroon ring-offset-2 ring-offset-store-paper"
                      : "opacity-60 hover:opacity-100",
                  )}
                >
                  <StoreImage src={photo.thumbnailUrl} alt="" sizes="72px" className="object-[50%_20%]" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="relative">
          <button
            type="button"
            onClick={(event) => view(current, event.currentTarget)}
            className="group relative block aspect-[2/3] w-full cursor-zoom-in overflow-hidden bg-store-paper-deep focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon"
            aria-label={`Open photo ${current + 1} of ${photos.length} full screen`}
          >
            <StoreImage
              key={main.url}
              src={main.url}
              alt={main.altText || name}
              sizes="(min-width: 1440px) 560px, 40vw"
              preload
              className="object-[50%_20%] motion-safe:animate-[store-fade_500ms_ease-out]"
            />
          </button>
          {photos.length > 1 ? (
            <div className="absolute right-4 bottom-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCurrent((value) => (value - 1 + photos.length) % photos.length)}
                className={square}
                aria-label="Previous photo"
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setCurrent((value) => (value + 1) % photos.length)}
                className={square}
                aria-label="Next photo"
              >
                <ArrowRight className="size-4" aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </div>
      </div>
      <PhotoViewer
        name={name}
        photos={photos}
        index={viewing}
        onIndex={setViewing}
        onClose={() => setViewing(null)}
        returnFocus={opener}
      />
    </div>
  );
}
