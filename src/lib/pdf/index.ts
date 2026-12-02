import "server-only";

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import PDFDocument from "pdfkit";

import { formatINRPlain } from "@/lib/money";

/**
 * Small pdfkit toolkit for invoices, packing slips and shipping labels.
 *
 * With the Noto fonts in `assets/fonts` (the normal case) the PDFs embed them, only the characters each
 * one uses: money prints as "₹1,234.00", and Hindi (Devanagari) names and addresses print too. Text in
 * a script neither font has (Tamil, emoji, …) prints as "?". Without the files, the built-in Helvetica
 * fonts are used as before: text is reduced to their character set and money prints as "Rs. 1,234.00".
 */

export type PdfDoc = InstanceType<typeof PDFDocument>;

const FONT_DIR = path.join(process.cwd(), "assets", "fonts");
const FONT_FILES = {
  Body: "NotoSans-Regular.ttf",
  "Body-Bold": "NotoSans-Bold.ttf",
  Deva: "NotoSansDevanagari-Regular.ttf",
  "Deva-Bold": "NotoSansDevanagari-Bold.ttf",
} as const;
type FontName = keyof typeof FONT_FILES;

let fontBytes: Map<FontName, Buffer> | null | undefined;

/** The Noto fonts' bytes (read once), or null when they are not installed. */
function loadFonts(): Map<FontName, Buffer> | null {
  if (fontBytes !== undefined) return fontBytes;
  const entries = Object.entries(FONT_FILES) as [FontName, string][];
  fontBytes = entries.every(([, file]) => existsSync(path.join(FONT_DIR, file)))
    ? new Map(entries.map(([name, file]) => [name, readFileSync(path.join(FONT_DIR, file))]))
    : null;
  return fontBytes;
}

/** True when the PDFs print ₹ and Hindi (the Noto fonts are installed). */
export function unicodeFontsAvailable(): boolean {
  return loadFonts() !== null;
}

export const FONT: { regular: string; bold: string; italic: string } = unicodeFontsAvailable()
  ? { regular: "Body", bold: "Body-Bold", italic: "Body" }
  : { regular: "Helvetica", bold: "Helvetica-Bold", italic: "Helvetica-Oblique" };

/** The currency as the PDFs print it: "₹", or "Rs." with the built-in fonts. */
export function pdfCurrency(): string {
  return unicodeFontsAvailable() ? "₹" : "Rs.";
}

/** Money as the PDFs print it: 149950 → "₹1,499.50" ("Rs. 1,499.50" with the built-in fonts). */
export function formatPdfMoney(paise: number): string {
  const plain = formatINRPlain(paise);
  return unicodeFontsAvailable() ? plain.replace("Rs. ", "₹") : plain;
}

const DEVANAGARI = /[\u0900-\u097F\uA8E0-\uA8FF\u1CD0-\u1CFF]/;
/** Spaces and joiners stay in the run they sit in (no font switch for a space between Hindi words). */
const NEUTRAL = /[\s\u200C\u200D]/;

/** Splits text into runs of Devanagari and of everything else, each printed with its own font. */
export function scriptRuns(text: string): { text: string; devanagari: boolean }[] {
  const runs: { text: string; devanagari: boolean }[] = [];
  for (const char of text) {
    const last = runs.at(-1);
    const devanagari = NEUTRAL.test(char) && last ? last.devanagari : DEVANAGARI.test(char);
    if (last && last.devanagari === devanagari) last.text += char;
    else runs.push({ text: char, devanagari });
  }
  return runs;
}

/**
 * Makes `doc.text`, `heightOfString` and `widthOfString` print Devanagari with the Devanagari font (the
 * same weight as the current font) and everything else with the current font, so every caller writes
 * plain `doc.text(...)` whatever the script.
 */
function printDevanagari(doc: PdfDoc): void {
  const text = doc.text.bind(doc) as (...args: unknown[]) => PdfDoc;
  const font = doc.font.bind(doc) as (...args: unknown[]) => PdfDoc;
  const height = doc.heightOfString.bind(doc) as (text: string, options?: object) => number;
  const width = doc.widthOfString.bind(doc) as (text: string, options?: object) => number;
  /** The font the caller chose (`doc.font`), and the one pdfkit draws with right now. */
  let chosen: string = FONT.regular;
  let active: string = FONT.regular;
  const use = (name: string) => {
    if (name !== active) font(name);
    active = name;
  };
  const fontFor = (run: { devanagari: boolean }) =>
    run.devanagari ? (chosen === "Body-Bold" ? "Deva-Bold" : "Deva") : chosen;

  doc.font = ((name: unknown, ...rest: unknown[]) => {
    if (typeof name === "string") {
      chosen = name;
      active = name;
    }
    return font(name, ...rest);
  }) as PdfDoc["font"];

  doc.text = ((value: unknown, ...args: unknown[]) => {
    const content = typeof value === "string" ? value : String(value ?? "");
    if (!DEVANAGARI.test(content)) return text(content, ...args);
    const optionsFirst = typeof args[0] === "object" && args[0] !== null;
    const options = ((optionsFirst ? args[0] : args[2]) ?? {}) as { continued?: boolean };
    const runs = scriptRuns(content);
    runs.forEach((run, index) => {
      use(fontFor(run));
      const runOptions = { ...options, continued: index < runs.length - 1 ? true : Boolean(options.continued) };
      if (index === 0 && !optionsFirst) text(run.text, args[0], args[1], runOptions);
      else text(run.text, runOptions);
    });
    use(chosen);
    return doc;
  }) as PdfDoc["text"];

  // pdfkit measures every word with these while it lays text out: they must leave the active font as
  // they found it (a Hindi word measured mid-line must not switch the line back to the Latin font).
  doc.widthOfString = ((value: string, options?: object) => {
    if (!DEVANAGARI.test(value)) return width(value, options);
    const before = active;
    let total = 0;
    for (const run of scriptRuns(value)) {
      use(fontFor(run));
      total += width(run.text, options);
    }
    use(before);
    return total;
  }) as PdfDoc["widthOfString"];

  doc.heightOfString = ((value: string, options?: object) => {
    if (!DEVANAGARI.test(value)) return height(value, options);
    const before = active;
    use(chosen);
    const latin = height(value, options);
    use(fontFor({ devanagari: true }));
    const devanagari = height(value, options);
    use(before);
    return Math.max(latin, devanagari);
  }) as PdfDoc["heightOfString"];
}

export function createPdf(options: { size?: string | [number, number]; margin?: number; title?: string } = {}): PdfDoc {
  const doc = new PDFDocument({
    size: options.size ?? "A4",
    margin: options.margin ?? 40,
    bufferPages: true,
    info: { Title: sanitizePdfText(options.title ?? "Document"), Producer: "Saree Shop Admin" },
  });
  const fonts = loadFonts();
  if (fonts) {
    for (const [name, bytes] of fonts) doc.registerFont(name, bytes);
    doc.font(FONT.regular);
    printDevanagari(doc);
  }
  return doc;
}

/** Collects the document into bytes. Call after all drawing; this ends the document. */
export function renderPdf(doc: PdfDoc): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on("error", reject);
    doc.end();
  });
}

const WIN_ANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

/** What the Noto fonts print: Latin with accents, Greek, Cyrillic, punctuation, currency signs, Devanagari. */
const PRINTABLE =
  /[\t\n\r\u0020-\u007E\u00A0-\u024F\u0300-\u036F\u0370-\u03FF\u0400-\u052F\u1E00-\u1EFF\u2000-\u206F\u20A0-\u20CF\u0900-\u097F\uA8E0-\uA8FF\u1CD0-\u1CFF]/;

/**
 * Replaces characters the PDF's fonts cannot print with "?": with the Noto fonts, anything outside
 * Latin, Greek, Cyrillic, punctuation, currency signs and Devanagari; with the built-in fonts, anything
 * outside ASCII, Latin-1 and the WinAnsi extras (and ₹ becomes "Rs.").
 */
export function sanitizePdfText(value: string | null | undefined): string {
  if (!value) return "";
  if (unicodeFontsAvailable()) {
    return Array.from(value.normalize("NFC"), (char) => (PRINTABLE.test(char) ? char : "?")).join("");
  }
  return value
    .replace(/₹/g, "Rs.")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, (char) => (WIN_ANSI_EXTRA.has(char) ? char : "?"));
}

export interface TableColumn<Row> {
  header: string;
  width: number;
  align?: "left" | "right" | "center";
  value: (row: Row) => string;
}

/**
 * Draws a simple table starting at the current y position, adding pages as needed.
 * Returns the y position after the table.
 */
export function drawTable<Row>(
  doc: PdfDoc,
  columns: TableColumn<Row>[],
  rows: Row[],
  options: { x?: number; fontSize?: number } = {},
): number {
  const x0 = options.x ?? doc.page.margins.left;
  const fontSize = options.fontSize ?? 9;
  const padding = 4;
  const bottomLimit = () => doc.page.height - doc.page.margins.bottom - 20;
  const totalWidth = columns.reduce((sum, column) => sum + column.width, 0);

  const drawHeader = (y: number): number => {
    doc.font(FONT.bold).fontSize(fontSize);
    const height =
      Math.max(
        ...columns.map((column) =>
          doc.heightOfString(sanitizePdfText(column.header), { width: column.width - padding * 2 }),
        ),
      ) +
      padding * 2;
    doc.rect(x0, y, totalWidth, height).fillAndStroke("#f1f1f1", "#cccccc");
    doc.fillColor("#000000");
    let x = x0;
    for (const column of columns) {
      doc.text(sanitizePdfText(column.header), x + padding, y + padding, {
        width: column.width - padding * 2,
        align: column.align ?? "left",
      });
      x += column.width;
    }
    return y + height;
  };

  let y = drawHeader(doc.y);
  doc.font(FONT.regular).fontSize(fontSize);
  for (const row of rows) {
    const cells = columns.map((column) => sanitizePdfText(column.value(row)));
    const height =
      Math.max(
        ...cells.map((cell, index) =>
          doc.heightOfString(cell || " ", { width: (columns[index]?.width ?? 0) - padding * 2 }),
        ),
      ) +
      padding * 2;
    if (y + height > bottomLimit()) {
      doc.addPage();
      y = drawHeader(doc.page.margins.top);
      doc.font(FONT.regular).fontSize(fontSize);
    }
    doc.rect(x0, y, totalWidth, height).stroke("#dddddd");
    let x = x0;
    cells.forEach((cell, index) => {
      const column = columns[index]!;
      doc
        .fillColor("#000000")
        .text(cell, x + padding, y + padding, { width: column.width - padding * 2, align: column.align ?? "left" });
      x += column.width;
    });
    y += height;
  }
  doc.x = x0;
  doc.y = y + 6;
  return doc.y;
}

/** Writes "label: value" rows right-aligned in a block (totals sections). */
export function drawKeyValueRows(
  doc: PdfDoc,
  rows: { label: string; value: string; bold?: boolean }[],
  options: { x: number; labelWidth: number; valueWidth: number; fontSize?: number },
): void {
  const fontSize = options.fontSize ?? 9;
  for (const row of rows) {
    const y = doc.y;
    doc.font(row.bold ? FONT.bold : FONT.regular).fontSize(fontSize);
    doc.text(sanitizePdfText(row.label), options.x, y, { width: options.labelWidth, align: "right" });
    doc.text(sanitizePdfText(row.value), options.x + options.labelWidth, y, {
      width: options.valueWidth,
      align: "right",
    });
    doc.y = y + fontSize + 5;
  }
}

/** Adds "Page n of m" footers (requires bufferPages: true). */
export function addPageNumbers(doc: PdfDoc): void {
  const range = doc.bufferedPageRange();
  for (let index = range.start; index < range.start + range.count; index += 1) {
    doc.switchToPage(index);
    // The footer sits below the bottom margin. Text placed there with a `width` makes pdfkit start a
    // new page, so the label is centred by hand and written without a width.
    const bottom = doc.page.height - doc.page.margins.bottom + 10;
    const contentWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    const label = `Page ${index + 1} of ${range.count}`;
    doc.font(FONT.regular).fontSize(8).fillColor("#666666");
    const labelWidth = doc.widthOfString(label);
    doc.text(label, doc.page.margins.left + (contentWidth - labelWidth) / 2, bottom, { lineBreak: false });
    doc.fillColor("#000000");
  }
}
