import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { previewEmailMessage } from "@/modules/notifications/notifications.service";

/** A logged email rendered from its order's current data (without attachments). */
export const GET = apiHandler({ params: z.object({ id: idSchema }) }, async ({ params }) =>
  ok(await previewEmailMessage(params.id)),
);
