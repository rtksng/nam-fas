import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { getRazorpayStatus } from "@/modules/razorpay/razorpay-status.service";

/** Whether online payments (Razorpay) are set up, and what to enter in the Razorpay Dashboard. */
export const GET = apiHandler({}, async () => ok(getRazorpayStatus()));
