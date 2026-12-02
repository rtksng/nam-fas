/**
 * Time-zone helpers. Timestamps are stored in UTC; the business time zone (settings, default
 * Asia/Kolkata) is used for display, date-range filters, order-number years and financial years.
 * Pure and client-safe (Intl only, no dependencies).
 */

import { DEFAULT_TIME_ZONE } from "@/config/constants";

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = partsFormatterCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    partsFormatterCache.set(timeZone, formatter);
  }
  return formatter;
}

/** Wall-clock components of `date` in `timeZone`. */
export function getZonedParts(date: Date, timeZone: string = DEFAULT_TIME_ZONE): ZonedParts {
  const parts = partsFormatter(timeZone).formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour") % 24,
    minute: read("minute"),
    second: read("second"),
  };
}

/** Offset (ms) of `timeZone` from UTC at instant `date`. */
function zoneOffsetMs(date: Date, timeZone: string): number {
  const p = getZonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - (date.getTime() - date.getMilliseconds());
}

/** UTC instant corresponding to a wall-clock time in `timeZone` (handles DST via two passes). */
export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  timeZone: string = DEFAULT_TIME_ZONE,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const first = guess - zoneOffsetMs(new Date(guess), timeZone);
  const second_ = guess - zoneOffsetMs(new Date(first), timeZone);
  return new Date(second_);
}

export function isValidDateOnly(value: string): boolean {
  const match = DATE_ONLY.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Start of a business-local calendar day ("2026-11-26") as a UTC instant. */
export function startOfZonedDay(dateOnly: string, timeZone: string = DEFAULT_TIME_ZONE): Date {
  const match = DATE_ONLY.exec(dateOnly);
  if (!match || !isValidDateOnly(dateOnly)) throw new RangeError(`Invalid date: ${dateOnly}`);
  return zonedTimeToUtc(Number(match[1]), Number(match[2]), Number(match[3]), 0, 0, 0, timeZone);
}

/** Exclusive end of a business-local day (start of the next day) as a UTC instant. */
export function endOfZonedDayExclusive(dateOnly: string, timeZone: string = DEFAULT_TIME_ZONE): Date {
  const start = startOfZonedDay(dateOnly, timeZone);
  const p = getZonedParts(new Date(start.getTime() + 36 * 3_600_000), timeZone);
  return zonedTimeToUtc(p.year, p.month, p.day, 0, 0, 0, timeZone);
}

/** Business-local calendar date ("YYYY-MM-DD") of an instant. */
export function toZonedDateOnly(date: Date, timeZone: string = DEFAULT_TIME_ZONE): string {
  const p = getZonedParts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Adds whole days to a "YYYY-MM-DD" string. */
export function addDaysToDateOnly(dateOnly: string, days: number): string {
  const match = DATE_ONLY.exec(dateOnly);
  if (!match) throw new RangeError(`Invalid date: ${dateOnly}`);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + days));
  return date.toISOString().slice(0, 10);
}

/** Number of calendar days between two "YYYY-MM-DD" strings (to − from). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Business-local year of an instant (order numbers). */
export function zonedYear(date: Date, timeZone: string = DEFAULT_TIME_ZONE): number {
  return getZonedParts(date, timeZone).year;
}

/**
 * Indian financial year (April–March) of an instant in the business time zone.
 * 2026-11-26 → { label: "2026-27", short: "2627", startYear: 2026 }.
 */
export function financialYear(
  date: Date,
  timeZone: string = DEFAULT_TIME_ZONE,
): { label: string; short: string; startYear: number } {
  const { year, month } = getZonedParts(date, timeZone);
  const startYear = month >= 4 ? year : year - 1;
  const endShort = String((startYear + 1) % 100).padStart(2, "0");
  return {
    label: `${startYear}-${endShort}`,
    short: `${String(startYear % 100).padStart(2, "0")}${endShort}`,
    startYear,
  };
}

const displayFormatterCache = new Map<string, Intl.DateTimeFormat>();

function displayFormatter(timeZone: string, options: Intl.DateTimeFormatOptions, key: string): Intl.DateTimeFormat {
  const cacheKey = `${timeZone}|${key}`;
  let formatter = displayFormatterCache.get(cacheKey);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-IN", { timeZone, ...options });
    displayFormatterCache.set(cacheKey, formatter);
  }
  return formatter;
}

function toDate(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value);
}

/** "26 Nov 2026, 2:05 pm" in the business time zone. */
export function formatDateTime(
  value: Date | string | number | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE,
): string {
  if (value === null || value === undefined) return "—";
  return displayFormatter(timeZone, { dateStyle: "medium", timeStyle: "short" }, "datetime").format(toDate(value));
}

/** "26 Nov 2026" in the business time zone. */
export function formatDate(
  value: Date | string | number | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE,
): string {
  if (value === null || value === undefined) return "—";
  return displayFormatter(timeZone, { dateStyle: "medium" }, "date").format(toDate(value));
}

/** Formats a date-only value ("2026-11-26" or a DB DATE at UTC midnight) without shifting the day. */
export function formatDateOnly(value: Date | string | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const iso = typeof value === "string" ? value.slice(0, 10) : value.toISOString().slice(0, 10);
  if (!isValidDateOnly(iso)) return "—";
  return displayFormatter("UTC", { dateStyle: "medium" }, "dateonly").format(new Date(`${iso}T00:00:00Z`));
}

/** IANA zone names ("Area/Location", e.g. Asia/Kolkata) or UTC. */
const IANA_ZONE_NAME = /^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/;

/**
 * True for an IANA time zone name the runtime knows. Abbreviations ("IST") and raw offsets ("+05:30")
 * are rejected even though Intl may accept them: PostgreSQL reads "IST" as Israel time and POSIX-style
 * offsets with the opposite sign, which would shift every date-based report.
 */
export function isValidTimeZone(timeZone: string): boolean {
  if (!IANA_ZONE_NAME.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}
