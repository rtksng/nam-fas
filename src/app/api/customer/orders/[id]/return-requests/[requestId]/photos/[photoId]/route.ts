import { apiHandler } from "@/lib/api/handler";
import { fileResponse } from "@/lib/api/responses";
import { myReturnPhoto } from "@/modules/return-requests/customer-return-requests.service";
import { customerReturnPhotoParamsSchema } from "@/modules/return-requests/return-requests.schemas";

/** One of the customer's own return-request photos (never cached). */
export const GET = apiHandler(
  { auth: "customer", params: customerReturnPhotoParamsSchema },
  async ({ customer, params }) => {
    const photo = await myReturnPhoto(customer!, params.id, params.requestId, params.photoId);
    return fileResponse(photo.bytes, {
      contentType: photo.contentType,
      filename: `return-photo-${params.photoId}.webp`,
    });
  },
);
