import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { listPublicCategories } from "@/modules/catalog/catalog.service";

/** The active categories in the owner's order, with how many products each shows. No sign-in. */
export const GET = apiHandler({ auth: "public" }, async () => ok(await listPublicCategories()));
