import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { listProviders } from "@/modules/shipping/shipping.service";

/** Available shipping providers, whether they are configured and what they support (never credentials). */
export const GET = apiHandler({}, async () => ok(listProviders()));
