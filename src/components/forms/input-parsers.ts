/**
 * Text ↔ value conversions for the numeric/date form inputs (pure, client-safe). Money never touches
 * floating point: rupee text is converted to integer paise with string arithmetic (`@/lib/money`).
 */
import { getZonedParts, zonedTimeToUtc } from "@/lib/datetime";
import { parsePercentToBps, parseRupeesToPaise } from "@/lib/money";

export type ParsedInput<T> = { kind: "empty" } | { kind: "valid"; value: T } | { kind: "invalid" };

const EMPTY: ParsedInput<never> = { kind: "empty" };
const INVALID: ParsedInput<never> = { kind: "invalid" };

/** True for values that mean "nothing entered" in a form (undefined, null, "", NaN). */
export function isBlankValue(value: unknown): boolean {
  return value === undefined || value === null || value === "" || (typeof value === "number" && Number.isNaN(value));
}

// ───────────── Money (rupees in the UI, integer paise in the form value) ─────────────

/** "1,499.50" / "₹1499.5" / "1499" → paise; "" → empty; anything else → invalid. */
export function parseMoneyInput(text: string): ParsedInput<number> {
  if (!text.trim()) return EMPTY;
  const paise = parseRupeesToPaise(text);
  return paise === null ? INVALID : { kind: "valid", value: paise };
}

/** Paise → editable rupee text without grouping: 149900 → "1499", 149950 → "1499.50"; blank → "". */
export function formatPaiseForInput(paise: number | null | undefined): string {
  if (typeof paise !== "number" || !Number.isSafeInteger(paise)) return "";
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const fraction = abs % 100;
  return fraction === 0 ? `${sign}${rupees}` : `${sign}${rupees}.${String(fraction).padStart(2, "0")}`;
}

// ───────────── Percent (percent in the UI, basis points in the form value) ─────────────

/** "12.5" / "12.5%" → 1250 bps (0–100%, up to 2 decimals); "" → empty; otherwise invalid. */
export function parsePercentInput(text: string): ParsedInput<number> {
  if (!text.trim()) return EMPTY;
  const bps = parsePercentToBps(text);
  return bps === null ? INVALID : { kind: "valid", value: bps };
}

/** 1250 → "12.5", 1800 → "18", 1205 → "12.05"; blank → "". */
export function formatBpsForInput(bps: number | null | undefined): string {
  if (typeof bps !== "number" || !Number.isSafeInteger(bps)) return "";
  const sign = bps < 0 ? "-" : "";
  const abs = Math.abs(bps);
  const whole = Math.floor(abs / 100);
  const fraction = abs % 100;
  if (fraction === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(fraction).padStart(2, "0").replace(/0$/, "")}`;
}

// ───────────── Whole numbers ─────────────

/** "1,200" → 1200; "-5" only with allowNegative; decimals/letters → invalid; "" → empty. */
export function parseIntegerInput(text: string, options: { allowNegative?: boolean } = {}): ParsedInput<number> {
  const cleaned = text.replace(/[,\s]/g, "");
  if (!cleaned) return EMPTY;
  const pattern = options.allowNegative ? /^[-−]?\d{1,15}$/ : /^\d{1,15}$/;
  if (!pattern.test(cleaned)) return INVALID;
  const value = Number(cleaned.replace("−", "-"));
  return Number.isSafeInteger(value) ? { kind: "valid", value: Object.is(value, -0) ? 0 : value } : INVALID;
}

export function formatIntegerForInput(value: number | null | undefined): string {
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : "";
}

// ───────────── Date-time (business time zone wall clock ↔ UTC ISO string) ─────────────

const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** UTC instant (ISO string/Date) → "YYYY-MM-DDTHH:mm" wall-clock value for <input type="datetime-local">. */
export function toDateTimeLocalValue(value: string | Date | null | undefined, timeZone: string): string {
  if (value === null || value === undefined || value === "") return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const p = getZonedParts(date, timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** "YYYY-MM-DDTHH:mm" wall-clock time in `timeZone` → UTC ISO string; null when invalid/empty. */
export function fromDateTimeLocalValue(local: string, timeZone: string): string | null {
  const match = LOCAL_DATE_TIME.exec(local.trim());
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return zonedTimeToUtc(year, month, day, hour, minute, second, timeZone).toISOString();
}
