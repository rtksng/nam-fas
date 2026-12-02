import { z } from "zod";

import { emailSchema, idSchema, paginationQuerySchema, searchQuerySchema } from "@/lib/validation/common";

import { CUSTOMER_EMAIL_TYPES } from "./notifications.types";

const emailTypeSchema = z.enum([...CUSTOMER_EMAIL_TYPES, "TEST", "SECURITY_ALERT", "CUSTOMER_CODE"] as const, {
  error: "Unknown email type.",
});
const customerEmailTypeSchema = z.enum(CUSTOMER_EMAIL_TYPES, { error: "Unknown email type." });

/** GET /emails */
export const listEmailsQuerySchema = paginationQuerySchema.extend({
  status: z.enum(["PENDING", "SENDING", "SENT", "FAILED", "SKIPPED"]).optional(),
  type: emailTypeSchema.optional(),
  orderId: idSchema.optional(),
  /** Order number or email address. */
  search: searchQuerySchema,
});
export type ListEmailsQuery = z.output<typeof listEmailsQuerySchema>;

/** PATCH /emails/settings: switch kinds of email on or off. */
export const updateEmailSettingsSchema = z.object({
  types: z
    .partialRecord(customerEmailTypeSchema, z.boolean())
    .refine((value) => Object.keys(value).length > 0, { error: "Choose at least one email to change." }),
});
export type UpdateEmailSettings = z.output<typeof updateEmailSettingsSchema>;

/** POST /emails/test */
export const sendTestEmailSchema = z.object({ to: emailSchema });
export type SendTestEmail = z.output<typeof sendTestEmailSchema>;

/** POST /emails/{id}/resend (optionally to a corrected address). */
export const resendEmailSchema = z.object({ toEmail: emailSchema.optional() });
export type ResendEmail = z.output<typeof resendEmailSchema>;

/** GET /emails/preview?type= (made-up example data). */
export const previewEmailQuerySchema = z.object({ type: emailTypeSchema });
