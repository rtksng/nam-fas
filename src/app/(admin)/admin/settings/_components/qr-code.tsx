import { encode } from "uqr";

import { cn } from "@/lib/utils";

/** One SVG path for the dark modules: sharp at any size, and no inline styles (Content Security Policy). */
function qrPath(value: string): { d: string; size: number } {
  const { data, size } = encode(value, { ecc: "M", border: 3 });
  let d = "";
  data.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) d += `M${x} ${y}h1v1h-1z`;
    });
  });
  return { d, size };
}

/**
 * A QR code (drawn locally with `uqr`: the secret never goes to a QR service). Always black on white,
 * with its own quiet zone, so phone cameras read it on any background.
 */
export function QrCode({ value, label, className }: { value: string; label: string; className?: string }) {
  const { d, size } = qrPath(value);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className={cn("rounded-md border bg-white", className)}
    >
      <rect width={size} height={size} fill="#ffffff" />
      <path d={d} fill="#000000" />
    </svg>
  );
}
