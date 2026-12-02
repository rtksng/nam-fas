import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { updateCategorySchema } from "@/modules/categories/categories.schemas";
import { getCategory, updateCategory } from "@/modules/categories/categories.service";

const params = z.object({ id: idSchema });

/** One category (any status) with its product counts. */
export const GET = apiHandler({ params }, async ({ params }) => ok(await getCategory(params.id)));

/** Partial update; `status` ACTIVE/INACTIVE on an archived category restores it. */
export const PATCH = apiHandler({ params, body: updateCategorySchema }, async ({ params, body, ctx }) =>
  ok(await updateCategory(params.id, body, ctx)),
);
