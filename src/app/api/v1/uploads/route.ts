import { z } from "zod";

import { UPLOAD_LIMITS } from "@/config/constants";
import { apiHandler } from "@/lib/api/handler";
import { created } from "@/lib/api/responses";
import { UnsupportedMediaTypeError, ValidationError } from "@/lib/errors";
import { processAndStoreImage } from "@/lib/storage/images";

const purposeSchema = z.enum(["product", "category", "logo", "banner"]);

/** Uploads an image (validated, re-encoded to WebP) and returns its storage key and URLs. */
export const POST = apiHandler(
  {
    multipart: { maxBytes: UPLOAD_LIMITS.maxImageBytes + 64 * 1024 },
    rateLimit: { limit: 60, windowSeconds: 300, bucket: "uploads" },
  },
  async ({ formData }) => {
    const purpose = purposeSchema.safeParse(formData?.get("purpose"));
    if (!purpose.success) throw new ValidationError("purpose must be one of: product, category, logo, banner.");
    const file = formData?.get("file");
    if (!(file instanceof File)) throw new UnsupportedMediaTypeError("Attach an image file in the 'file' field.");
    const image = await processAndStoreImage(file, purpose.data);
    return created(image);
  },
);
