import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { getPublicShop } from "@/modules/catalog/catalog.service";

/** The shop's name, logo and contacts, and the rules customers see (delivery, COD, returns). No sign-in. */
export const GET = apiHandler({ auth: "public" }, async () => ok(await getPublicShop()));
