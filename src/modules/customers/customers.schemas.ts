/**
 * Customer input validation (client-safe). Phone numbers are normalized to E.164 and emails are
 * lower-cased here, so services and the database only ever see canonical values.
 */
import { z } from "zod";

import { recipientAddressSchema } from "@/lib/validation/address";
import {
  idSchema,
  nullableText,
  optionalEmailSchema,
  optionalPhoneSchema,
  optionalText,
  paginationQuerySchema,
  phoneSchema,
  requiredText,
  searchQuerySchema,
} from "@/lib/validation/common";

export const CUSTOMER_LIMITS = {
  nameMax: 120,
  notesMax: 2000,
  emailMax: 254,
  addressLabelMax: 40,
} as const;

/** Postal codes accepted by the database (`customer_addresses_pincode_chk`); Indian PIN codes are stricter. */
const POSTAL_CODE_PATTERN = /^[0-9A-Za-z][0-9A-Za-z -]{2,9}$/;

const customerNameSchema = requiredText(CUSTOMER_LIMITS.nameMax, "Name");

/** Email for PATCH payloads: absent = keep, `null` or "" = clear, otherwise a valid (lower-cased) email. */
const nullableEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(CUSTOMER_LIMITS.emailMax, { error: "Email must be at most 254 characters." })
  .nullable()
  .optional()
  .transform((value, ctx) => {
    if (value === undefined) return undefined;
    if (value === null || value === "") return null;
    if (!z.email().safeParse(value).success) {
      ctx.addIssue({ code: "custom", message: "Enter a valid email address." });
      return z.NEVER;
    }
    return value;
  });

/** Treats blank query-string values as absent. */
const blankToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

// ───────────── Addresses ─────────────

/** A recipient address in the customer's address book (+ optional label such as "Home"). */
export const customerAddressSchema = recipientAddressSchema
  .safeExtend({ label: optionalText(CUSTOMER_LIMITS.addressLabelMax) })
  .superRefine((address, ctx) => {
    const isIndia = typeof address.country === "string" && address.country.trim().toLowerCase() === "india";
    if (!isIndia && typeof address.pincode === "string" && !POSTAL_CODE_PATTERN.test(address.pincode)) {
      ctx.addIssue({ code: "custom", path: ["pincode"], message: "Enter a valid postal code." });
    }
  });

export type CustomerAddressInput = z.input<typeof customerAddressSchema>;
export type CustomerAddress = z.output<typeof customerAddressSchema>;

/** POST /customers/{id}/addresses. The first address always becomes the default. */
export const createCustomerAddressSchema = customerAddressSchema.safeExtend({
  isDefault: z.boolean({ error: "isDefault must be true or false." }).optional(),
});

export type CreateCustomerAddressInput = z.input<typeof createCustomerAddressSchema>;
export type CreateCustomerAddress = z.output<typeof createCustomerAddressSchema>;

/**
 * PATCH /customers/{id}/addresses/{addressId}: any subset of the address fields (`null` or "" clears
 * label, line2 and landmark). The service re-validates the merged address as a whole.
 */
export const updateCustomerAddressSchema = z.object({
  label: nullableText(CUSTOMER_LIMITS.addressLabelMax),
  name: requiredText(120, "Recipient name").optional(),
  phone: phoneSchema.optional(),
  line1: requiredText(200, "Address line 1").optional(),
  line2: nullableText(200),
  landmark: nullableText(120),
  city: requiredText(80, "City").optional(),
  state: requiredText(80, "State").optional(),
  pincode: z
    .string()
    .trim()
    .min(3, { error: "Enter a valid PIN / postal code." })
    .max(10, { error: "Enter a valid PIN / postal code." })
    .optional(),
  country: z
    .string()
    .trim()
    .min(2, { error: "Enter a valid country." })
    .max(60, { error: "Enter a valid country." })
    .optional(),
  isDefault: z.boolean({ error: "isDefault must be true or false." }).optional(),
});

export type UpdateCustomerAddressInput = z.input<typeof updateCustomerAddressSchema>;
export type UpdateCustomerAddress = z.output<typeof updateCustomerAddressSchema>;

// ───────────── Customers ─────────────

/** POST /customers. */
export const createCustomerSchema = z.object({
  name: customerNameSchema,
  phone: phoneSchema,
  email: optionalEmailSchema,
  notes: optionalText(CUSTOMER_LIMITS.notesMax),
  /** Optional first address (becomes the default address). */
  address: customerAddressSchema.nullable().optional(),
  /** Create even when another customer has the same phone number or email. */
  allowDuplicate: z.boolean({ error: "allowDuplicate must be true or false." }).optional(),
});

export type CreateCustomerInput = z.input<typeof createCustomerSchema>;
export type CreateCustomer = z.output<typeof createCustomerSchema>;

/** PATCH /customers/{id}: any subset; `email: null` (or "") removes the email, `notes: null` clears notes. */
export const updateCustomerSchema = z.object({
  name: customerNameSchema.optional(),
  phone: phoneSchema.optional(),
  email: nullableEmailSchema,
  notes: nullableText(CUSTOMER_LIMITS.notesMax),
  /** Save even when the new phone number / email belongs to another customer. */
  allowDuplicate: z.boolean({ error: "allowDuplicate must be true or false." }).optional(),
});

export type UpdateCustomerInput = z.input<typeof updateCustomerSchema>;
export type UpdateCustomer = z.output<typeof updateCustomerSchema>;

// ───────────── Queries & params ─────────────

export const CUSTOMER_SORTS = ["created_desc", "name_asc", "last_order_desc"] as const;
export type CustomerSort = (typeof CUSTOMER_SORTS)[number];

/** GET /customers. `search` matches name, email or (digits of) the phone number. */
export const listCustomersQuerySchema = paginationQuerySchema.extend({
  search: searchQuerySchema,
  sort: z
    .enum(CUSTOMER_SORTS, { error: "Sort must be created_desc, name_asc or last_order_desc." })
    .default("created_desc"),
});

export type ListCustomersQueryInput = z.input<typeof listCustomersQuerySchema>;
export type ListCustomersQuery = z.output<typeof listCustomersQuerySchema>;

/** GET /customers/duplicates. Without phone and email the result is empty. */
export const customerDuplicatesQuerySchema = z.object({
  phone: optionalPhoneSchema,
  email: optionalEmailSchema,
  excludeId: z.preprocess(blankToUndefined, idSchema.optional()),
});

export type CustomerDuplicatesQuery = z.output<typeof customerDuplicatesQuerySchema>;

/** GET /customers/{id}/orders. */
export const customerOrdersQuerySchema = paginationQuerySchema;
export type CustomerOrdersQuery = z.output<typeof customerOrdersQuerySchema>;

export const customerIdParamsSchema = z.object({ id: idSchema });
export const customerAddressParamsSchema = z.object({ id: idSchema, addressId: idSchema });
