/**
 * The invoice list's month filter (pure, unit-tested): the current month and the eleven before it, each
 * with its first and last day for the API's inclusive `from`/`to` (business days).
 */

export interface MonthOption {
  /** "YYYY-MM", as kept in the page address. */
  value: string;
  label: string;
  from: string;
  to: string;
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** The month `value` ("YYYY-MM") as an option, or null when it is not a real month. */
export function monthOption(value: string | null | undefined): MonthOption | null {
  const match = /^(\d{4})-(\d{2})$/.exec(value ?? "");
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12 || year < 2000 || year > 2100) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    value: `${year}-${pad(month)}`,
    label: `${MONTH_NAMES[month - 1]} ${year}`,
    from: `${year}-${pad(month)}-01`,
    to: `${year}-${pad(month)}-${pad(lastDay)}`,
  };
}

/** The month of `today` ("YYYY-MM-DD", business day) and the `count - 1` months before it, newest first. */
export function recentMonths(today: string, count = 12): MonthOption[] {
  const [year, month] = today.split("-").map(Number) as [number, number];
  const options: MonthOption[] = [];
  for (let back = 0; back < count; back += 1) {
    const index = year * 12 + (month - 1) - back;
    const option = monthOption(`${Math.floor(index / 12)}-${pad((index % 12) + 1)}`);
    if (option) options.push(option);
  }
  return options;
}
