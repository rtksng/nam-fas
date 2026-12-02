import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { updateSettingsSchema } from "@/modules/settings/settings.schemas";
import { getSettings, updateSettings } from "@/modules/settings/settings.service";

export const GET = apiHandler({}, async () => ok(await getSettings()));

export const PATCH = apiHandler({ body: updateSettingsSchema }, async ({ body, ctx }) =>
  ok(await updateSettings(body, ctx)),
);
