/**
 * Time zone choices for the business settings (pure, client-safe). Built from the runtime's IANA list
 * (`Intl.supportedValuesOf("timeZone")`), which still uses some old names (Chrome and Node list
 * "Asia/Calcutta", not "Asia/Kolkata"), so those are shown under their current names, and the saved value
 * is always offered even when the runtime does not list it.
 */
import { DEFAULT_TIME_ZONE } from "@/config/constants";
import { isValidTimeZone } from "@/lib/datetime";

/** Old IANA names some runtimes still report → current names. */
const CURRENT_ZONE_NAMES: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Europe/Kiev": "Europe/Kyiv",
};

/** Extra words to find a zone by (country, abbreviation, old name). */
const ZONE_KEYWORDS: Record<string, string[]> = {
  "Asia/Kolkata": ["India", "IST", "Calcutta"],
  "Asia/Kathmandu": ["Nepal"],
  "Asia/Dubai": ["UAE"],
  "Asia/Dhaka": ["Bangladesh"],
  "Asia/Colombo": ["Sri Lanka"],
  "Europe/London": ["UK", "Britain"],
  "America/New_York": ["US", "Eastern"],
  UTC: ["GMT", "Coordinated Universal Time"],
};

/** The runtime's IANA time zone names ([] when the browser cannot list them). */
export function supportedTimeZoneNames(): string[] {
  try {
    return typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  } catch {
    return [];
  }
}

/**
 * Sorted, de-duplicated zone names the API accepts, with current names for renamed zones, plus UTC, the
 * default (Asia/Kolkata) and the saved value.
 */
export function timeZoneOptions(
  current: string | null | undefined,
  supported: readonly string[] = supportedTimeZoneNames(),
): string[] {
  const names = new Set<string>();
  for (const zone of supported) names.add(CURRENT_ZONE_NAMES[zone] ?? zone);
  names.add("UTC");
  names.add(DEFAULT_TIME_ZONE);
  const valid = [...names].filter((zone) => isValidTimeZone(zone));
  if (current && !valid.includes(current)) valid.push(current);
  return valid.sort((a, b) => a.localeCompare(b, "en"));
}

/** "GMT+05:30" for Asia/Kolkata at `at` ("" when the runtime cannot tell). */
export function timeZoneOffsetLabel(zone: string, at: Date): string {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
      .formatToParts(at)
      .find((item) => item.type === "timeZoneName");
    return part?.value === "GMT" ? "GMT+00:00" : (part?.value ?? "");
  } catch {
    return "";
  }
}

/** "America/Argentina/Buenos_Aires" → "Buenos Aires (America/Argentina)". */
export function timeZoneLabel(zone: string): string {
  const parts = zone.split("/");
  if (parts.length < 2) return zone;
  const city = (parts.pop() ?? zone).replace(/_/g, " ");
  return `${city} (${parts.join("/")})`;
}

/** Words the search box matches: the full name, the city with spaces, and known keywords. */
export function timeZoneKeywords(zone: string): string[] {
  return [zone, zone.replace(/_/g, " "), ...(ZONE_KEYWORDS[zone] ?? [])];
}
