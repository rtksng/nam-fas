/**
 * Website return request input (client-safe). The customer's request travels as the `request` field of
 * a multipart form, with up to 4 `photos`.
 */
import { z } from "zod";

import { idSchema, optionalText, requiredText } from "@/lib/validation/common";

import { RETURN_REQUEST_LIMITS, RETURN_REQUEST_REASONS } from "./return-requests.rules";

/** The JSON in the `request` field of POST /api/customer/orders/{id}/return-requests. */
export const returnRequestInputSchema = z.object({
  reason: z.enum(RETURN_REQUEST_REASONS, { error: "Choose why you are returning the items." }),
  details: optionalText(RETURN_REQUEST_LIMITS.maxDetails),
  items: z
    .array(
      z.object({
        orderItemId: idSchema,
        quantity: z.number({ error: "Enter a quantity." }).int({ error: "Enter a whole number." }).min(1).max(100),
      }),
      { error: "Choose the items to return." },
    )
    .min(1, { error: "Choose the items to return." })
    .max(30)
    .refine((items) => new Set(items.map((item) => item.orderItemId)).size === items.length, {
      error: "The same item appears more than once.",
    }),
});

/** POST /api/v1/return-requests/{id}/decline. */
export const declineReturnRequestSchema = z.object({
  reason: requiredText(RETURN_REQUEST_LIMITS.maxDeclineReason, "A reason for the customer"),
});

export const returnRequestParamsSchema = z.object({ id: idSchema });
export const returnRequestPhotoParamsSchema = z.object({ id: idSchema, photoId: idSchema });
export const customerReturnPhotoParamsSchema = z.object({ id: idSchema, requestId: idSchema, photoId: idSchema });

export type ReturnRequestInput = z.output<typeof returnRequestInputSchema>;
export type DeclineReturnRequest = z.output<typeof declineReturnRequestSchema>;
