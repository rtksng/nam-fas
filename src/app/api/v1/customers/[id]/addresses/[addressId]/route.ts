import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { customerAddressParamsSchema, updateCustomerAddressSchema } from "@/modules/customers/customers.schemas";
import { deleteCustomerAddress, updateCustomerAddress } from "@/modules/customers/customers.service";

/** Partially updates an address; `isDefault: true` makes it the customer's default address. */
export const PATCH = apiHandler(
  { params: customerAddressParamsSchema, body: updateCustomerAddressSchema },
  async ({ params, body, ctx }) => ok(await updateCustomerAddress(params.id, params.addressId, body, ctx)),
);

/** Deletes an address (a remaining address is promoted when the default is deleted). */
export const DELETE = apiHandler({ params: customerAddressParamsSchema }, async ({ params, ctx }) =>
  ok(await deleteCustomerAddress(params.id, params.addressId, ctx)),
);
