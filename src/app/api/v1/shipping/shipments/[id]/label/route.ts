import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { fileResponse } from "@/lib/api/responses";
import { idSchema, queryBooleanSchema } from "@/lib/validation/common";
import { getShippingLabel } from "@/modules/shipping/shipping.service";

export const GET = apiHandler(
  {
    document: "The shipping label",
    params: z.object({ id: idSchema }),
    query: z.object({ download: queryBooleanSchema }),
  },
  async ({ params, query }) => {
    const label = await getShippingLabel(params.id);
    return fileResponse(label.bytes, {
      contentType: "application/pdf",
      filename: label.filename,
      download: query.download === true,
    });
  },
);
