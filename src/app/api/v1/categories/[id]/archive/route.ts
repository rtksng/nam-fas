import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { archiveCategory } from "@/modules/categories/categories.service";

const params = z.object({ id: idSchema });

/** Archives a category; 409 while it still has ACTIVE products. */
export const POST = apiHandler({ params }, async ({ params, ctx }) => ok(await archiveCategory(params.id, ctx)));
