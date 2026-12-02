import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { myAddressParamsSchema } from "@/modules/customer-accounts/customer-accounts.schemas";
import { deleteMyAddress, updateMyAddress } from "@/modules/customer-accounts/customer-accounts.service";
import { updateCustomerAddressSchema } from "@/modules/customers/customers.schemas";

const writeLimit = { limit: 30, windowSeconds: 60, store: "db" as const, bucket: "customer-address" };

/** Changes one of the customer's own addresses (another customer's address is a 404). */
export const PATCH = apiHandler(
  { auth: "customer", params: myAddressParamsSchema, body: updateCustomerAddressSchema, rateLimit: writeLimit },
  async ({ customer, params, body, ctx }) => ok(await updateMyAddress(customer!, params.id, body, ctx)),
);

/** Deletes one of the customer's own addresses; orders keep their own copy. */
export const DELETE = apiHandler(
  { auth: "customer", params: myAddressParamsSchema, rateLimit: writeLimit },
  async ({ customer, params, ctx }) => ok(await deleteMyAddress(customer!, params.id, ctx)),
);
