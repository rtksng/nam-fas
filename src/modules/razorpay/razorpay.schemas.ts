/**
 * Razorpay request validation (client-safe: used by forms and route handlers). Money is integer paise.
 */
import { z } from "zod";

import { MONEY_LIMITS } from "@/config/constants";
import { paiseSchema } from "@/lib/validation/common";

import { MIN_RAZORPAY_AMOUNT } from "./razorpay.rules";

/**
 * POST /payments/{id}/razorpay-refunds. The two-step code (while two-step sign-in is on) or else the
 * password confirms it; both are left out of the stored idempotency hash.
 */
export const razorpayRefundSchema = z.object({
  amount: paiseSchema({ min: 1, max: MONEY_LIMITS.maxOrderTotal, label: "Refund amount" }).min(MIN_RAZORPAY_AMOUNT, {
    error: "Razorpay's smallest refund is ₹1.",
  }),
  reason: z
    .string({ error: "Refund reason is required." })
    .trim()
    .min(3, { error: "Refund reason must be at least 3 characters." })
    .max(500, { error: "Refund reason must be at most 500 characters." }),
  code: z.string().trim().max(64, { error: "That code is too long." }).optional(),
  password: z.string().max(200, { error: "That password is too long." }).optional(),
});
export type RazorpayRefundInput = z.input<typeof razorpayRefundSchema>;
export type RazorpayRefund = z.output<typeof razorpayRefundSchema>;

/** Fields never stored, not even hashed. */
export const RAZORPAY_REFUND_SECRET_FIELDS = ["code", "password"] as const;
