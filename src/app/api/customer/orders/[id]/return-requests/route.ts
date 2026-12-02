import { apiHandler } from "@/lib/api/handler";
import { created } from "@/lib/api/responses";
import { ValidationError } from "@/lib/errors";
import { zodToValidationError } from "@/lib/validation/zod-errors";
import { customerOrderParamsSchema } from "@/modules/checkout/checkout.schemas";
import { requestMyReturn } from "@/modules/return-requests/customer-return-requests.service";
import { RETURN_REQUEST_LIMITS } from "@/modules/return-requests/return-requests.rules";
import { returnRequestInputSchema } from "@/modules/return-requests/return-requests.schemas";

/**
 * Asks for a return of a delivered website order (multipart form): `request` = JSON `{ reason, details?,
 * items: [{ orderItemId, quantity }] }`, and up to 4 `photos` (JPEG, PNG, WebP or AVIF; shrink them in the
 * browser first: the whole request may be at most 12 MB).
 */
export const POST = apiHandler(
  {
    auth: "customer",
    params: customerOrderParamsSchema,
    multipart: { maxBytes: RETURN_REQUEST_LIMITS.maxRequestBytes },
    rateLimit: { limit: 10, windowSeconds: 3600, store: "db", bucket: "customer-return-request" },
  },
  async ({ customer, params, formData }) => {
    const raw = formData?.get("request");
    let json: unknown;
    try {
      json = typeof raw === "string" ? (JSON.parse(raw) as unknown) : undefined;
    } catch {
      json = undefined;
    }
    if (json === undefined) {
      throw new ValidationError("Send the request as JSON in the 'request' field.", [
        { path: "request", message: "Send the request as JSON in the 'request' field." },
      ]);
    }
    const parsed = returnRequestInputSchema.safeParse(json);
    if (!parsed.success) throw zodToValidationError(parsed.error);
    const photos = (formData?.getAll("photos") ?? []).filter((entry): entry is File => entry instanceof File);
    return created(await requestMyReturn(customer!, params.id, parsed.data, photos));
  },
);
