import { apiHandler } from "@/lib/api/handler";
import { created } from "@/lib/api/responses";
import { createCustomerAddressSchema, customerIdParamsSchema } from "@/modules/customers/customers.schemas";
import { addCustomerAddress } from "@/modules/customers/customers.service";

/** Adds an address to the customer's address book (the first one becomes the default). */
export const POST = apiHandler(
  { params: customerIdParamsSchema, body: createCustomerAddressSchema },
  async ({ params, body, ctx }) => created(await addCustomerAddress(params.id, body, ctx)),
);
