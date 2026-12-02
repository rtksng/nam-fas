import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { updateEmailSettingsSchema } from "@/modules/notifications/notifications.schemas";
import { getEmailSettings, updateEmailSettings } from "@/modules/notifications/notifications.service";

/** Whether sending is set up, and which customer emails are switched on. */
export const GET = apiHandler({}, async () => ok(await getEmailSettings()));

/** Switches kinds of customer email on or off: `{ types: { ORDER_PACKED: true } }`. */
export const PATCH = apiHandler({ body: updateEmailSettingsSchema }, async ({ body, ctx }) =>
  ok(await updateEmailSettings(body, ctx)),
);
