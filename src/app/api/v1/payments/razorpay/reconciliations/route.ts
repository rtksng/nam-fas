import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { listReconciliationRuns, reconcileDayByHand } from "@/modules/razorpay/reconciliation.service";

const runBody = z.object({
  /** "YYYY-MM-DD" (business time zone); yesterday when omitted. */
  day: z.string().trim().max(10).optional(),
});

/** The daily checks of Razorpay against the shop, newest day first (the last 14 days that have one). */
export const GET = apiHandler({}, async () => ok(await listReconciliationRuns()));

/** Compares a day now (yesterday by default, up to 60 days back). Limited: each run asks Razorpay. */
export const POST = apiHandler(
  { body: runBody, rateLimit: { limit: 10, windowSeconds: 10 * 60, bucket: "razorpay-reconcile" } },
  async ({ body, ctx }) => ok(await reconcileDayByHand(body, ctx)),
);
