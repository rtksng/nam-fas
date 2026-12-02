/**
 * Helpers shared by the form field components and `FormErrorSummary` (pure, client-safe).
 */

/** DOM id of the control rendered for a form field name ("shippingAddress.pincode" → "field-shippingAddress-pincode"). */
export function fieldIdFor(name: string): string {
  return `field-${name.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

export interface FlatFieldError {
  /** Dot path of the field ("items.0.quantity"). */
  path: string;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * Flattens React Hook Form's nested `errors` object into `{ path, message }` pairs, in field order.
 * Skips `root` errors (form-level; read them from `errors.root`) and DOM `ref`s.
 */
export function flattenFieldErrors(errors: unknown, prefix = ""): FlatFieldError[] {
  if (!isRecord(errors)) return [];
  const result: FlatFieldError[] = [];
  for (const [key, value] of Object.entries(errors)) {
    if (key === "ref" || (!prefix && key === "root")) continue;
    if (!isRecord(value)) continue;
    // Field arrays: errors.items.root holds the array-level message ("Add at least one item").
    if (key === "root") {
      if (typeof value.message === "string" && value.message) result.push({ path: prefix, message: value.message });
      continue;
    }
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value.message === "string" && typeof value.type === "string") {
      if (value.message) result.push({ path, message: value.message });
      continue;
    }
    result.push(...flattenFieldErrors(value, path));
  }
  return result;
}
