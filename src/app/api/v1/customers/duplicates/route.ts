import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { customerDuplicatesQuerySchema } from "@/modules/customers/customers.schemas";
import { findDuplicates } from "@/modules/customers/customers.service";

/** Potential duplicates for a phone number and/or email (optionally excluding one customer). */
export const GET = apiHandler({ query: customerDuplicatesQuerySchema }, async ({ query }) =>
  ok(await findDuplicates(query)),
);
