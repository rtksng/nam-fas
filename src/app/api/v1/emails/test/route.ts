import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { sendTestEmailSchema } from "@/modules/notifications/notifications.schemas";
import { sendTestEmail } from "@/modules/notifications/notifications.service";

/** Sends a test email right away and returns the outcome (status SENT or FAILED with the reason). */
export const POST = apiHandler(
  { body: sendTestEmailSchema, rateLimit: { limit: 10, windowSeconds: 600, bucket: "email-test" } },
  async ({ body, ctx }) => ok(await sendTestEmail(body, ctx)),
);
