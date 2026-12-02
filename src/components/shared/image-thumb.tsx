"use client";

import { ImageIcon } from "lucide-react";
import Image from "next/image";
import * as React from "react";

import { cn } from "@/lib/utils";

const SIZES = {
  xs: { box: "size-8", px: 32, icon: "size-3.5" },
  sm: { box: "size-10", px: 40, icon: "size-4" },
  md: { box: "size-14", px: 56, icon: "size-5" },
  lg: { box: "size-20", px: 80, icon: "size-6" },
  xl: { box: "size-32", px: 128, icon: "size-8" },
} as const;

export interface ImageThumbProps {
  /** Image URL (e.g. a product `thumbnailUrl`); empty → placeholder icon. */
  src?: string | null;
  /** Required alternative text; pass "" only when the image is purely decorative. */
  alt: string;
  size?: keyof typeof SIZES;
  /** Rounded corners (default) or a circle. */
  shape?: "rounded" | "circle";
  className?: string;
}

/**
 * Small square image preview with a placeholder icon when there is no image or it fails to load.
 * Images are served by /media or the storage CDN, so they are rendered unoptimised.
 */
export function ImageThumb({ src, alt, size = "sm", shape = "rounded", className }: ImageThumbProps) {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const config = SIZES[size];
  const showImage = Boolean(src) && failedSrc !== src;
  // An image that failed before hydration never fires onError for React: detect it when the node attaches.
  const detectEarlyFailure = React.useCallback(
    (node: HTMLImageElement | null) => {
      if (node && src && node.complete && node.naturalWidth === 0) setFailedSrc(src);
    },
    [src],
  );
  return (
    <span
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden bg-muted text-muted-foreground ring-1 ring-foreground/10",
        shape === "circle" ? "rounded-full" : "rounded-md",
        config.box,
        className,
      )}
    >
      {showImage && src ? (
        <Image
          ref={detectEarlyFailure}
          src={src}
          alt={alt}
          width={config.px}
          height={config.px}
          unoptimized
          loading="lazy"
          className="size-full object-cover"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <>
          <ImageIcon className={config.icon} aria-hidden="true" />
          {alt ? <span className="sr-only">{alt} (no image)</span> : null}
        </>
      )}
    </span>
  );
}
