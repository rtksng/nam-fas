import { apiHandler } from "@/lib/api/handler";
import { paginated } from "@/lib/api/responses";
import { listEmailsQuerySchema } from "@/modules/notifications/notifications.schemas";
import { listEmailMessages } from "@/modules/notifications/notifications.service";

/** The customer email log, newest first (filter by status, type, order, or search order number / address). */
export const GET = apiHandler({ query: listEmailsQuerySchema }, async ({ query }) => {
  const result = await listEmailMessages(query);
  return paginated(result.data, result.meta);
});
