import { inflateSync } from "node:zlib";

/**
 * Minimal text extraction for the PDFs pdfkit produces, enough to assert what is printed (titles, names,
 * amounts, ₹, Hindi) without a PDF parser dependency. Page content streams are Flate-compressed; every
 * text run is a hex string inside a `[...] TJ` (or `<...> Tj`) operator, after a `/F1 9 Tf` that picks
 * the font. Standard fonts (WinAnsi) spell text byte by byte; embedded fonts (the Noto fonts, Identity-H)
 * spell glyph numbers, two bytes each, which the font's ToUnicode table maps back to text.
 */

const TOKENS = /\/([A-Za-z0-9_.+-]+)\s+[\d.]+\s+Tf|\[([^\]]*)\]\s*TJ|<([0-9A-Fa-f]*)>\s*Tj/g;
const HEX_STRING = /<([0-9A-Fa-f]*)>/g;
const OBJECT = /(\d+) 0 obj\s*([\s\S]*?)endobj/g;

interface PdfObject {
  dictionary: string;
  stream: string | null;
}

function parseObjects(pdf: Buffer): Map<string, PdfObject> {
  const objects = new Map<string, PdfObject>();
  const text = pdf.toString("latin1");
  for (const match of text.matchAll(OBJECT)) {
    const body = match[2] ?? "";
    const streamAt = body.indexOf("stream");
    if (streamAt === -1) {
      objects.set(match[1]!, { dictionary: body, stream: null });
      continue;
    }
    let start = streamAt + "stream".length;
    if (body[start] === "\r") start += 1;
    if (body[start] === "\n") start += 1;
    const end = body.lastIndexOf("endstream");
    const raw = Buffer.from(body.slice(start, end), "latin1");
    let stream: string;
    try {
      stream = inflateSync(raw).toString("latin1");
    } catch {
      stream = raw.toString("latin1");
    }
    objects.set(match[1]!, { dictionary: body.slice(0, streamAt), stream });
  }
  return objects;
}

function utf16(hex: string): string {
  const bytes = Buffer.from(hex.length % 4 === 0 ? hex : hex.padStart(Math.ceil(hex.length / 4) * 4, "0"), "hex");
  let result = "";
  for (let index = 0; index + 1 < bytes.length; index += 2) result += String.fromCharCode(bytes.readUInt16BE(index));
  return result;
}

/** A ToUnicode CMap: glyph code → text. */
function parseCmap(cmap: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of (block[1] ?? "").matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(parseInt(pair[1]!, 16), utf16(pair[2]!));
    }
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = block[1] ?? "";
    for (const range of body.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\[[^\]]*\]|<[0-9A-Fa-f]+>)/g)) {
      const low = parseInt(range[1]!, 16);
      const high = parseInt(range[2]!, 16);
      const target = range[3]!;
      if (target.startsWith("[")) {
        const values = [...target.matchAll(HEX_STRING)].map((part) => utf16(part[1] ?? ""));
        values.forEach((value, offset) => map.set(low + offset, value));
      } else {
        const first = utf16(target.slice(1, -1));
        const base = first.charCodeAt(first.length - 1);
        for (let code = low; code <= high; code += 1) {
          map.set(code, first.slice(0, -1) + String.fromCharCode(base + (code - low)));
        }
      }
    }
  }
  return map;
}

/** Font resource name (F1, F2, …) → its ToUnicode map, for embedded fonts only. */
function fontMaps(objects: Map<string, PdfObject>): Map<string, Map<number, string>> {
  const maps = new Map<string, Map<number, string>>();
  for (const object of objects.values()) {
    const fonts = /\/Font\s*<<([\s\S]*?)>>/.exec(object.dictionary);
    if (!fonts) continue;
    for (const entry of (fonts[1] ?? "").matchAll(/\/([A-Za-z0-9_.+-]+)\s+(\d+) 0 R/g)) {
      const font = objects.get(entry[2]!);
      const toUnicode = font ? /\/ToUnicode\s+(\d+) 0 R/.exec(font.dictionary) : null;
      const cmap = toUnicode ? objects.get(toUnicode[1]!)?.stream : null;
      if (cmap && /\/Subtype\s*\/Type0/.test(font!.dictionary)) maps.set(entry[1]!, parseCmap(cmap));
    }
  }
  return maps;
}

function decode(hex: string, map: Map<number, string> | undefined): string {
  if (!map) return Buffer.from(hex, "hex").toString("latin1");
  let text = "";
  for (let index = 0; index + 3 < hex.length; index += 4)
    text += map.get(parseInt(hex.slice(index, index + 4), 16)) ?? "";
  return text;
}

/** Text runs in drawing order (one per drawn line / table cell line / font change). */
export function pdfTextRuns(bytes: Uint8Array): string[] {
  const objects = parseObjects(Buffer.from(bytes));
  const maps = fontMaps(objects);
  const runs: string[] = [];
  for (const object of objects.values()) {
    if (!object.stream || !/\bBT\b/.test(object.stream)) continue;
    let map: Map<number, string> | undefined;
    for (const match of object.stream.matchAll(TOKENS)) {
      if (match[1] !== undefined) {
        map = maps.get(match[1]);
      } else if (match[2] !== undefined) {
        runs.push([...match[2].matchAll(HEX_STRING)].map((part) => decode(part[1] ?? "", map)).join(""));
      } else {
        runs.push(decode(match[3] ?? "", map));
      }
    }
  }
  return runs;
}

/** All printed text joined with single spaces (wrapped lines become one sentence again). */
export function pdfText(bytes: Uint8Array): string {
  return pdfTextRuns(bytes).join(" ").replace(/\s+/g, " ").trim();
}

/** Number of pages in the document. */
export function pdfPageCount(bytes: Uint8Array): number {
  return (
    Buffer.from(bytes)
      .toString("latin1")
      .match(/\/Type \/Page\b(?!s)/g)?.length ?? 0
  );
}

/** True when the bytes look like a PDF file. */
export function isPdf(bytes: Uint8Array): boolean {
  return Buffer.from(bytes.slice(0, 5)).toString("latin1") === "%PDF-";
}
