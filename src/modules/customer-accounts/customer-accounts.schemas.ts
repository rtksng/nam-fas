/**
 * Customer API input (client-safe). Names and phone numbers follow the admin's rules (phones become
 * E.164); addresses use the admin's address schemas (customers.schemas.ts).
 */
import { z } from "zod";

import { idSchema, phoneSchema, requiredText } from "@/lib/validation/common";

/** PATCH /api/customer/me: the name and the contact phone (both needed once, to complete the profile). */
export const updateMyProfileSchema = z
  .object({
    name: requiredText(120, "Name").optional(),
    phone: phoneSchema.optional(),
  })
  .refine((input) => input.name !== undefined || input.phone !== undefined, {
    error: "Send a name or a phone number to change.",
  });

export const myAddressParamsSchema = z.object({ id: idSchema });

export type UpdateMyProfile = z.output<typeof updateMyProfileSchema>;
