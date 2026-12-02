/**
 * Money helpers. All amounts are integer paise (₹1 = 100 paise); percentages are basis points
 * (1% = 100 bps). Pure and client-safe — never use floating point for money arithmetic.
 */

export const BPS_DENOMINATOR = 10_000;

export function isPaise(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** Integer division rounding half up, for non-negative integers. */
export function roundDiv(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator <= 0 || numerator < 0) {
    throw new RangeError(`roundDiv expects non-negative safe integers (got ${numerator}/${denominator})`);
  }
  return Math.floor((2 * numerator + denominator) / (2 * denominator));
}

/** amount × bps / 10000, rounded half up. */
export function applyBps(amount: number, bps: number): number {
  return roundDiv(amount * bps, BPS_DENOMINATOR);
}

/** Tax included in a GST-inclusive amount: amount × r / (10000 + r), rounded half up. */
export function includedTax(inclusiveAmount: number, rateBps: number): number {
  if (rateBps <= 0 || inclusiveAmount <= 0) return 0;
  return roundDiv(inclusiveAmount * rateBps, BPS_DENOMINATOR + rateBps);
}

/**
 * Splits `total` across `weights` proportionally using the largest-remainder method.
 * The result sums exactly to `total`; ties are broken by original order.
 */
export function allocateProportionally(total: number, weights: number[]): number[] {
  if (total < 0 || !Number.isSafeInteger(total)) throw new RangeError("total must be a non-negative integer");
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  if (weights.length === 0) return [];
  if (weightSum <= 0) {
    if (total === 0) return weights.map(() => 0);
    throw new RangeError("weights must sum to a positive number");
  }
  const raw = weights.map((weight) => {
    const product = total * weight;
    return { floor: Math.floor(product / weightSum), remainder: product % weightSum };
  });
  let remaining = total - raw.reduce((sum, part) => sum + part.floor, 0);
  const order = raw
    .map((part, index) => ({ index, remainder: part.remainder }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const result = raw.map((part) => part.floor);
  for (const { index } of order) {
    if (remaining <= 0) break;
    result[index] = (result[index] ?? 0) + 1;
    remaining -= 1;
  }
  return result;
}

const RUPEE_INPUT = /^\s*(\d{1,10})(?:\.(\d{0,2}))?\s*$/;

/**
 * Parses a rupee string typed by the admin ("1499", "1,499.5", "₹1,499.50") into paise.
 * Returns null for invalid input. No floating point involved.
 */
export function parseRupeesToPaise(input: string): number | null {
  const cleaned = input.replace(/[₹,\s]/g, "").replace(/^rs\.?/i, "");
  const match = RUPEE_INPUT.exec(cleaned);
  if (!match) return null;
  const rupees = Number(match[1]);
  const fraction = (match[2] ?? "").padEnd(2, "0");
  const paise = rupees * 100 + Number(fraction || "0");
  return Number.isSafeInteger(paise) ? paise : null;
}

/** "149950" paise → "1499.50" (for form inputs). */
export function paiseToRupeeString(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

const inrFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const inrCompactFormatter = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  notation: "compact",
  maximumFractionDigits: 1,
});

/** Formats paise as Indian currency: 149950 → "₹1,499.50". */
export function formatINR(paise: number | null | undefined): string {
  if (paise === null || paise === undefined) return "—";
  return inrFormatter.format(paise / 100);
}

/** Compact Indian currency for charts: 12500000 → "₹1.3L". */
export function formatINRCompact(paise: number): string {
  return inrCompactFormatter.format(paise / 100);
}

/** ASCII-only currency formatting (PDF standard fonts lack ₹): 149950 → "Rs. 1,499.50". */
export function formatINRPlain(paise: number): string {
  const formatted = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
    Math.abs(paise) / 100,
  );
  return `${paise < 0 ? "-" : ""}Rs. ${formatted}`;
}

/** 1250 bps → "12.5%". */
export function formatBps(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const fraction = Math.abs(bps % 100);
  if (fraction === 0) return `${whole}%`;
  return `${whole}.${String(fraction).padStart(2, "0").replace(/0$/, "")}%`;
}

/** "12.5" (percent string) → 1250 bps; null when invalid. */
export function parsePercentToBps(input: string): number | null {
  const match = /^\s*(\d{1,3})(?:\.(\d{0,2}))?\s*%?\s*$/.exec(input);
  if (!match) return null;
  const value = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0");
  return value <= BPS_DENOMINATOR ? value : null;
}
