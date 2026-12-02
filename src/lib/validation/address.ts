/**
 * Address schemas shared by customers, orders (snapshots) and settings. Client-safe.
 */
import { z } from "zod";

import { INDIAN_STATES } from "./indian-states";
import { indianPincodeSchema, optionalText, phoneSchema, requiredText } from "./common";

const COUNTRY_MESSAGE = "Enter the country, for example India.";
const countrySchema = z
  .string()
  .trim()
  .min(2, { error: COUNTRY_MESSAGE })
  .max(60, { error: "The country can have at most 60 characters." })
  .default("India");

/** Postal address without recipient (business / pickup addresses). */
export const postalAddressSchema = z
  .object({
    line1: requiredText(200, "Address line 1"),
    line2: optionalText(200),
    landmark: optionalText(120),
    city: requiredText(80, "City"),
    state: requiredText(80, "State"),
    pincode: z
      .string()
      .trim()
      .min(3, { error: "Enter a valid PIN code." })
      .max(10, { error: "Enter a valid PIN code." }),
    country: countrySchema,
  })
  .superRefine((address, ctx) => validateIndianAddress(address, ctx));

/** Address with recipient name and phone (shipping / billing / customer addresses). */
export const recipientAddressSchema = z
  .object({
    name: requiredText(120, "Recipient name"),
    phone: phoneSchema,
    line1: requiredText(200, "Address line 1"),
    line2: optionalText(200),
    landmark: optionalText(120),
    city: requiredText(80, "City"),
    state: requiredText(80, "State"),
    pincode: z
      .string()
      .trim()
      .min(3, { error: "Enter a valid PIN code." })
      .max(10, { error: "Enter a valid PIN code." }),
    country: countrySchema,
  })
  .superRefine((address, ctx) => validateIndianAddress(address, ctx));

function validateIndianAddress(address: { country: string; pincode: string; state: string }, ctx: z.RefinementCtx) {
  if (address.country.trim().toLowerCase() !== "india") return;
  if (!indianPincodeSchema.safeParse(address.pincode).success) {
    ctx.addIssue({ code: "custom", path: ["pincode"], message: "Enter a valid 6-digit PIN code." });
  }
  const known = INDIAN_STATES.some((state) => state.name.toLowerCase() === address.state.trim().toLowerCase());
  if (!known) {
    ctx.addIssue({ code: "custom", path: ["state"], message: "Select a valid Indian state or union territory." });
  }
}

export type PostalAddress = z.output<typeof postalAddressSchema>;
export type RecipientAddress = z.output<typeof recipientAddressSchema>;
export type RecipientAddressInput = z.input<typeof recipientAddressSchema>;

/** One-line rendering for tables and PDFs. */
export function formatAddressLines(address: Partial<PostalAddress> | null | undefined): string[] {
  if (!address) return [];
  const cityLine = [address.city, address.state].filter(Boolean).join(", ");
  return [
    address.line1,
    address.line2,
    address.landmark ? `Landmark: ${address.landmark}` : undefined,
    [cityLine, address.pincode].filter(Boolean).join(" - "),
    address.country && address.country.toLowerCase() !== "india" ? address.country : undefined,
  ].filter((line): line is string => Boolean(line && line.trim()));
}
