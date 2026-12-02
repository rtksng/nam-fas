import Image from "next/image";

import { cn } from "@/lib/utils";

export interface BrandMarkProps {
  shopName: string;
  logoUrl?: string | null;
  className?: string;
}

/**
 * Square shop mark: the uploaded logo, or the shop's first letter on the brand colour. Decorative — always
 * render the shop name as text next to it.
 */
export function BrandMark({ shopName, logoUrl, className }: BrandMarkProps) {
  const initial = shopName.trim().charAt(0).toUpperCase() || "S";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg text-sm font-semibold",
        logoUrl ? "bg-card ring-1 ring-border" : "bg-primary text-primary-foreground",
        className,
      )}
    >
      {logoUrl ? (
        <Image src={logoUrl} alt="" fill unoptimized sizes="64px" className="object-contain p-0.5" />
      ) : (
        initial
      )}
    </span>
  );
}
