import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import type { EmailType } from "@/modules/notifications/notifications.types";
import { previewEmailQuerySchema } from "@/modules/notifications/notifications.schemas";
import { previewSampleEmail } from "@/modules/notifications/notifications.service";

/** A kind of email filled with made-up example data: `{ subject, html, text, source: "sample" }`. */
export const GET = apiHandler({ query: previewEmailQuerySchema }, async ({ query }) =>
  ok(await previewSampleEmail(query.type as EmailType)),
);
