import Image from "next/image";

import { cn } from "@/lib/utils";

/**
 * A catalog photo. Photos served by the shop itself (`/media/...`) go through Next.js's image resizing
 * (a size for each screen); photos from a public bucket address are shown as they are.
 */
export function StoreImage({
  src,
  alt,
  sizes,
  preload = false,
  className,
}: {
  src: string;
  alt: string;
  /** How wide the photo shows at each screen width (see next/image `sizes`). */
  sizes: string;
  /** Load at once (the first photo a visitor sees, e.g. a product's main photo). */
  preload?: boolean;
  className?: string;
}) {
  return (
    <Image
      src={src}
      alt={alt}
      fill
      sizes={sizes}
      preload={preload}
      unoptimized={!src.startsWith("/")}
      className={cn("object-cover", className)}
    />
  );
}
