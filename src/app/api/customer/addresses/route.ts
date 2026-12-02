import { apiHandler } from "@/lib/api/handler";
import { created, ok } from "@/lib/api/responses";
import { addMyAddress, listMyAddresses } from "@/modules/customer-accounts/customer-accounts.service";
import { createCustomerAddressSchema } from "@/modules/customers/customers.schemas";

/** The signed-in customer's saved addresses (the default first). */
export const GET = apiHandler({ auth: "customer" }, async ({ customer }) => ok(await listMyAddresses(customer!)));

/** Saves an address; the first one (or `isDefault: true`) becomes the default. Needs a complete profile. */
export const POST = apiHandler(
  {
    auth: "customer",
    body: createCustomerAddressSchema,
    rateLimit: { limit: 30, windowSeconds: 60, store: "db", bucket: "customer-address" },
  },
  async ({ customer, body, ctx }) => created(await addMyAddress(customer!, body, ctx)),
);
