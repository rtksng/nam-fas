/**
 * The shopping cart's lines (pure, client-safe): what the browser keeps until checkout. Only variant ids
 * and quantities are stored; prices, names and stock always come fresh from the cart quote
 * (`POST /api/public/cart/quote`), so a stored cart can never show a stale price.
 */
import { PUBLIC_CART_LIMITS } from "@/modules/catalog/catalog.rules";

export interface CartLine {
  variantId: string;
  quantity: number;
}

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clampQuantity(quantity: number): number {
  return Math.min(PUBLIC_CART_LIMITS.maxQuantity, Math.max(1, Math.trunc(quantity)));
}

/** A stored cart, checked: anything malformed is dropped, repeats merged, limits applied. */
export function parseCartLines(raw: string | null | undefined): CartLine[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const lines: CartLine[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const { variantId, quantity } = entry as Record<string, unknown>;
    if (typeof variantId !== "string" || !ID_PATTERN.test(variantId)) continue;
    if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity < 1) continue;
    const id = variantId.toLowerCase();
    const existing = lines.find((line) => line.variantId === id);
    if (existing) existing.quantity = clampQuantity(existing.quantity + quantity);
    else if (lines.length < PUBLIC_CART_LIMITS.maxLines)
      lines.push({ variantId: id, quantity: clampQuantity(quantity) });
  }
  return lines;
}

/** Adds units of an item (at most `maxQuantity` of one item; a full cart takes no new item). */
export function addCartLine(lines: readonly CartLine[], variantId: string, quantity = 1): CartLine[] {
  const id = variantId.toLowerCase();
  const existing = lines.find((line) => line.variantId === id);
  if (existing) {
    return lines.map((line) =>
      line.variantId === id ? { ...line, quantity: clampQuantity(line.quantity + quantity) } : line,
    );
  }
  if (lines.length >= PUBLIC_CART_LIMITS.maxLines) return [...lines];
  return [...lines, { variantId: id, quantity: clampQuantity(quantity) }];
}

/** Sets an item's quantity (below 1 removes it). */
export function setCartLineQuantity(lines: readonly CartLine[], variantId: string, quantity: number): CartLine[] {
  const id = variantId.toLowerCase();
  if (quantity < 1) return lines.filter((line) => line.variantId !== id);
  return lines.map((line) => (line.variantId === id ? { ...line, quantity: clampQuantity(quantity) } : line));
}

export function removeCartLine(lines: readonly CartLine[], variantId: string): CartLine[] {
  const id = variantId.toLowerCase();
  return lines.filter((line) => line.variantId !== id);
}

/** True when another unit of the item fits in the cart. */
export function canAddToCart(lines: readonly CartLine[], variantId: string): boolean {
  const existing = lines.find((line) => line.variantId === variantId.toLowerCase());
  return existing ? existing.quantity < PUBLIC_CART_LIMITS.maxQuantity : lines.length < PUBLIC_CART_LIMITS.maxLines;
}

export function cartUnitCount(lines: readonly CartLine[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}
