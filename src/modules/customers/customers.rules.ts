/**
 * Customer rules (pure, client-safe): search-term interpretation and PATCH change detection for
 * customers and their addresses. No I/O.
 */
import { normalizePhone } from "@/lib/validation/phone";

// ───────────── Search ─────────────

/** A numeric search term needs at least this many digits before it is matched against phone numbers. */
export const MIN_PHONE_SEARCH_DIGITS = 3;

/** Characters people use when typing phone numbers ("+91 98765-43210", "(0) 98765 43210"). */
const PHONE_LIKE = /^[+\d\s().-]+$/;

export interface CustomerSearchTerms {
  /** Trimmed term, matched case-insensitively anywhere in the name and email. */
  text: string;
  /**
   * Digit fragment matched anywhere in the stored E.164 phone, or null when the term does not look
   * like (part of) a phone number. Dialling prefixes ("00", a leading trunk "0") are dropped.
   */
  phoneDigits: string | null;
  /** The normalized E.164 number when the term is a complete phone number in any accepted format. */
  phoneExact: string | null;
}

/**
 * Interprets a free-text customer search. Returns null for an empty term.
 * `"98765 43210"` → digits `9876543210` + exact `+919876543210`; `"43210"` → digits only;
 * `"Priya"` → name/email text only.
 */
export function parseCustomerSearch(raw: string | null | undefined): CustomerSearchTerms | null {
  const text = (raw ?? "").trim();
  if (!text) return null;

  let phoneDigits: string | null = null;
  let phoneExact: string | null = null;
  if (PHONE_LIKE.test(text)) {
    let digits = text.replace(/\D/g, "");
    if (!text.startsWith("+")) {
      if (digits.startsWith("00")) digits = digits.slice(2);
      else if (digits.startsWith("0")) digits = digits.slice(1);
    }
    if (digits.length >= MIN_PHONE_SEARCH_DIGITS) phoneDigits = digits;
    phoneExact = normalizePhone(text);
  }
  return { text, phoneDigits, phoneExact };
}

/** Escapes LIKE / ILIKE wildcards so user input matches literally (shared implementation). */
export { escapeLikePattern } from "@/lib/like-pattern";

// ───────────── Customer PATCH ─────────────

export const CUSTOMER_EDITABLE_FIELDS = ["name", "phone", "email", "notes"] as const;
export type CustomerEditableField = (typeof CUSTOMER_EDITABLE_FIELDS)[number];

export interface CustomerFields {
  name: string;
  phone: string;
  email: string | null;
  notes: string | null;
}

/** Normalized PATCH payload: `undefined` = not provided, `null` = clear (email/notes only). */
export interface CustomerPatch {
  name?: string;
  phone?: string;
  email?: string | null;
  notes?: string | null;
}

export interface CustomerPatchDiff {
  /** Names of the fields whose value actually changes (safe to audit: no values). */
  changed: CustomerEditableField[];
  /** Only the changed fields with their new values. */
  data: Partial<CustomerFields>;
}

/** Compares an already-normalized PATCH with the stored customer and keeps only real changes. */
export function diffCustomerPatch(current: CustomerFields, patch: CustomerPatch): CustomerPatchDiff {
  const changed: CustomerEditableField[] = [];
  const data: Partial<CustomerFields> = {};
  if (patch.name !== undefined && patch.name !== current.name) {
    changed.push("name");
    data.name = patch.name;
  }
  if (patch.phone !== undefined && patch.phone !== current.phone) {
    changed.push("phone");
    data.phone = patch.phone;
  }
  if (patch.email !== undefined && (patch.email ?? null) !== current.email) {
    changed.push("email");
    data.email = patch.email ?? null;
  }
  if (patch.notes !== undefined && (patch.notes ?? null) !== current.notes) {
    changed.push("notes");
    data.notes = patch.notes ?? null;
  }
  return { changed, data };
}

// ───────────── Address PATCH ─────────────

export const ADDRESS_FIELDS = [
  "label",
  "name",
  "phone",
  "line1",
  "line2",
  "landmark",
  "city",
  "state",
  "pincode",
  "country",
] as const;
export type AddressField = (typeof ADDRESS_FIELDS)[number];

/** Address book fields as stored (NULL for empty optional fields). */
export interface StoredAddressFields {
  label: string | null;
  name: string;
  phone: string;
  line1: string;
  line2: string | null;
  landmark: string | null;
  city: string;
  state: string;
  pincode: string;
  country: string;
}

/** Normalized address PATCH: `undefined` = keep, `null` = clear (optional fields only). */
export type AddressPatch = {
  [K in AddressField]?: StoredAddressFields[K] | null;
};

const CLEARABLE_ADDRESS_FIELDS: ReadonlySet<AddressField> = new Set(["label", "line2", "landmark"]);

export interface AddressPatchResult {
  merged: StoredAddressFields;
  changed: AddressField[];
}

/**
 * Applies a PATCH to a stored address. `null` clears optional fields (label, line2, landmark) and is
 * ignored for required ones (the schema never produces it). The merged address must be validated as a
 * whole afterwards (e.g. PIN code vs. country).
 */
export function mergeAddressPatch(current: StoredAddressFields, patch: AddressPatch): AddressPatchResult {
  const merged: StoredAddressFields = { ...current };
  const changed: AddressField[] = [];
  for (const field of ADDRESS_FIELDS) {
    const value = patch[field];
    if (value === undefined) continue;
    if (value === null && !CLEARABLE_ADDRESS_FIELDS.has(field)) continue;
    if (value === current[field]) continue;
    (merged as Record<AddressField, string | null>)[field] = value;
    changed.push(field);
  }
  return { merged, changed };
}

/** Converts stored NULLs to `undefined` so a stored address can be re-validated with the input schema. */
export function addressToInput(address: StoredAddressFields): {
  [K in AddressField]: Exclude<StoredAddressFields[K], null> | undefined;
} {
  return {
    label: address.label ?? undefined,
    name: address.name,
    phone: address.phone,
    line1: address.line1,
    line2: address.line2 ?? undefined,
    landmark: address.landmark ?? undefined,
    city: address.city,
    state: address.state,
    pincode: address.pincode,
    country: address.country,
  };
}
