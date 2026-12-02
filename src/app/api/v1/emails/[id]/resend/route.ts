import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { created } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { resendEmailSchema } from "@/modules/notifications/notifications.schemas";
import { resendEmail } from "@/modules/notifications/notifications.service";

/** Queues a copy of a logged order email (optionally to a corrected address); it goes out within seconds. */
export const POST = apiHandler(
  { params: z.object({ id: idSchema }), body: resendEmailSchema },
  async ({ params, body, ctx }) => created(await resendEmail(params.id, body, ctx)),
);
