/**
 * Website checkout input (client-safe): the customer's order, and what Razorpay Checkout hands back.
 * The admin app checks a filed order request against the same schema again.
 */
import { z } from "zod";

import { idSchema, optionalText } from "@/lib/validation/common";
import { cartQuoteSchema } from "@/modules/catalog/catalog.schemas";

export const CUSTOMER_NOTES_MAX = 500;

/** POST /api/customer/orders (Idempotency-Key required). */
export const placeOrderSchema = z.object({
  items: cartQuoteSchema.shape.items,
  /** One of the customer's saved addresses. */
  addressId: idSchema,
  paymentMode: z.enum(["PREPAID", "COD"], { error: "Choose PREPAID (pay online) or COD (cash on delivery)." }),
  customerNotes: optionalText(CUSTOMER_NOTES_MAX),
});

/** POST /api/customer/orders/{id}/pay/verify: Razorpay Checkout's success data. */
export const verifyPaymentSchema = z.object({
  razorpayOrderId: z.string().regex(/^order_[A-Za-z0-9]{1,30}$/, { error: "Not a Razorpay order id." }),
  razorpayPaymentId: z.string().regex(/^pay_[A-Za-z0-9]{1,30}$/, { error: "Not a Razorpay payment id." }),
  razorpaySignature: z.string().regex(/^[0-9a-fA-F]{64}$/, { error: "Not a Razorpay signature." }),
});

export const customerOrderParamsSchema = z.object({ id: idSchema });

/** What a PAY request carries (the order it is about). */
export const payRequestPayloadSchema = z.object({ orderId: idSchema });

export type PlaceOrder = z.output<typeof placeOrderSchema>;
export type PlaceOrderInput = z.input<typeof placeOrderSchema>;
export type VerifyPayment = z.output<typeof verifyPaymentSchema>;

// ───────────── My orders (storefront step 7) ─────────────

export const CANCEL_REASON_MAX = 300;

/** POST /api/customer/orders/{id}/cancel. */
export const cancelMyOrderSchema = z.object({ reason: optionalText(CANCEL_REASON_MAX) });

/** What a CANCEL request carries. */
export const cancelRequestPayloadSchema = z.object({
  orderId: idSchema,
  reason: z.string().max(CANCEL_REASON_MAX).optional(),
});

/** GET /api/customer/orders. */
export const myOrdersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(500).default(1),
});

export type CancelMyOrder = z.output<typeof cancelMyOrderSchema>;
