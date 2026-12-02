/**
 * Swatch colours for the colour names sarees are described with (pure, client-safe). A name the shop
 * typed that is not listed shows a neutral swatch (the name is always written next to it).
 */
const SWATCHES: Record<string, string> = {
  red: "#b91c1c",
  maroon: "#7a1f2b",
  wine: "#5b1030",
  pink: "#f08bb4",
  "rani pink": "#d61f69",
  "baby pink": "#f7c6d5",
  peach: "#f5b195",
  orange: "#e8772e",
  rust: "#b2532c",
  mustard: "#d1a118",
  yellow: "#f2c230",
  gold: "#c9a24a",
  beige: "#e2d3b6",
  cream: "#f3ead7",
  ivory: "#f6f0e1",
  "off white": "#f4f1ea",
  white: "#ffffff",
  silver: "#c8c8cc",
  grey: "#9a9ca3",
  gray: "#9a9ca3",
  black: "#151515",
  navy: "#1f2b5b",
  "navy blue": "#1f2b5b",
  blue: "#2f61b5",
  "sky blue": "#86bce8",
  "royal blue": "#2449a8",
  teal: "#0f7470",
  turquoise: "#2bb3b1",
  green: "#2e7d38",
  "bottle green": "#0d4a2c",
  "emerald green": "#0f7a4f",
  emerald: "#0f7a4f",
  mint: "#a8e2c6",
  olive: "#6f7a2e",
  lavender: "#c3b4e5",
  lilac: "#c8a2d6",
  purple: "#6b2c8f",
  violet: "#5b3aa6",
  magenta: "#c1257c",
  mauve: "#b07a9a",
  brown: "#76492b",
  coffee: "#5b3a29",
  copper: "#b0643a",
};

/** The swatch colour for a colour name, or null when the name is not a known colour. */
export function swatchColor(name: string): string | null {
  return SWATCHES[name.trim().toLowerCase()] ?? null;
}

/** Light swatches need a visible edge on a white page. */
export function isLightSwatch(hex: string): boolean {
  const value = Number.parseInt(hex.slice(1), 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return 0.299 * r + 0.587 * g + 0.114 * b > 200;
}
