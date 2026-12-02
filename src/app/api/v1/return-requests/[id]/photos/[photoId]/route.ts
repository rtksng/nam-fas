import { apiHandler } from "@/lib/api/handler";
import { fileResponse } from "@/lib/api/responses";
import { returnRequestPhotoParamsSchema } from "@/modules/return-requests/return-requests.schemas";
import { getReturnRequestPhoto } from "@/modules/return-requests/return-requests.service";

/** One photo of a website return request (never cached). */
export const GET = apiHandler({ params: returnRequestPhotoParamsSchema }, async ({ params }) => {
  const photo = await getReturnRequestPhoto(params.id, params.photoId);
  return fileResponse(photo.bytes, { contentType: photo.contentType, filename: `return-photo-${params.photoId}.webp` });
});
