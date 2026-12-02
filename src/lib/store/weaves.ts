/**
 * A line about a collection or weave, by the words in its name (pure, client-safe): where it is woven,
 * or what it is like. A name the shop typed that matches nothing gets no line.
 */
const LINES: [keyword: string, line: string][] = [
  ["kanjivaram", "Kanchipuram, Tamil Nadu"],
  ["kanchipuram", "Kanchipuram, Tamil Nadu"],
  ["banarasi", "Varanasi, Uttar Pradesh"],
  ["benarasi", "Varanasi, Uttar Pradesh"],
  ["chanderi", "Chanderi, Madhya Pradesh"],
  ["maheshwari", "Maheshwar, Madhya Pradesh"],
  ["paithani", "Paithan, Maharashtra"],
  ["patola", "Patan, Gujarat"],
  ["bandhani", "Kutch and Jamnagar, Gujarat"],
  ["ajrakh", "Kutch, Gujarat"],
  ["jamdani", "Bengal"],
  ["tant", "Bengal"],
  ["kota", "Kota, Rajasthan"],
  ["leheriya", "Jaipur, Rajasthan"],
  ["sambalpuri", "Sambalpur, Odisha"],
  ["ikat", "Pochampally, Telangana"],
  ["mysore", "Mysuru, Karnataka"],
  ["kalamkari", "Srikalahasti, Andhra Pradesh"],
  ["tussar", "Bhagalpur, Bihar"],
  ["bridal", "For the wedding day, and the years after"],
  ["handloom", "Jamdani, ikat, tant and more, from the hand loom"],
  ["silk", "Pure silks from India's weaving towns"],
  ["cotton", "Breathable cottons for every day"],
  ["linen", "Slubbed linen for warm days"],
  ["organza", "Sheer and crisp, with a soft sheen"],
  ["georgette", "Grainy and fluid, for evenings"],
  ["chiffon", "Light, airy, easy to drape"],
  ["printed", "Block prints and painted florals"],
];

export function weaveLine(name: string): string | null {
  const words = name.toLowerCase();
  return LINES.find(([keyword]) => words.includes(keyword))?.[1] ?? null;
}

/** A collection's name without the trailing "Sarees" ("Kanjivaram Sarees" → "Kanjivaram"). */
export function shortCollectionName(name: string): string {
  return name.replace(/\s+sarees?$/i, "").trim() || name;
}

/** The occasions of a wedding week, in the order they happen; everything else is a celebration. */
export const WEDDING_WEEK = ["Haldi", "Mehendi", "Sangeet", "Cocktail", "Wedding", "Reception"];
const CELEBRATION_ORDER = ["Festive", "Puja", "Party", "Office", "Casual"];

/** Occasions split into the wedding week (in order) and every other celebration (known ones first). */
export function groupOccasions<T extends { value: string }>(occasions: T[]): { weddingWeek: T[]; celebrations: T[] } {
  const rank = (list: string[], value: string) => {
    const index = list.findIndex((entry) => entry.toLowerCase() === value.toLowerCase());
    return index < 0 ? list.length : index;
  };
  const inWeek = (value: string) => rank(WEDDING_WEEK, value) < WEDDING_WEEK.length;
  return {
    weddingWeek: occasions
      .filter((entry) => inWeek(entry.value))
      .sort((a, b) => rank(WEDDING_WEEK, a.value) - rank(WEDDING_WEEK, b.value)),
    celebrations: occasions
      .filter((entry) => !inWeek(entry.value))
      .sort((a, b) => rank(CELEBRATION_ORDER, a.value) - rank(CELEBRATION_ORDER, b.value)),
  };
}
