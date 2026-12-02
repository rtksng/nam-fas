import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { deleteMyAccount } from "@/modules/customer-accounts/customer-accounts.service";

const confirmSchema = z.object({
  confirm: z.literal(true, { error: "Confirm that you want to delete your account." }),
});

/** The session cookie under both of its names (with the __Secure- prefix on https), cleared. */
const CLEARED_COOKIES = ["saree-customer.session_token", "__Secure-saree-customer.session_token"].map(
  (name) => `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${name.startsWith("__Secure-") ? "; Secure" : ""}`,
);

/**
 * Deletes the signed-in customer's website account (needs `{ confirm: true }` and a sign-in within the
 * last 10 minutes): personal details are removed or anonymised; orders and invoices keep their own copy.
 */
export const POST = apiHandler(
  {
    auth: "customer",
    body: confirmSchema,
    rateLimit: { limit: 5, windowSeconds: 3600, store: "db", bucket: "customer-delete" },
  },
  async ({ customer, ctx }) => {
    await deleteMyAccount(customer!, ctx);
    const response = Response.json({ data: { deleted: true } }, { status: 200 });
    for (const cookie of CLEARED_COOKIES) response.headers.append("set-cookie", cookie);
    return response;
  },
);
