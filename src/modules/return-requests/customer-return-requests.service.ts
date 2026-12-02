import "server-only";

import type { ServiceContext } from "@/lib/api/handler";
import { db, withTransaction } from "@/lib/db";
import { BusinessRuleError, NotFoundError, ValidationError } from "@/lib/errors";
import { isUniqueViolation } from "@/lib/errors/prisma";
import { reencodeImage } from "@/lib/storage/images";
import { recordAudit } from "@/modules/audit/audit.service";
import type { CustomerReturnRequestDto } from "@/modules/checkout/checkout.types";
import { getMyOrder } from "@/modules/checkout/customer-orders.service";
import type { CustomerPrincipal } from "@/modules/customer-accounts/customer-accounts.types";

import { RETURN_REQUEST_LIMITS } from "./return-requests.rules";
import type { ReturnRequestInput } from "./return-requests.schemas";

/**
 * A website customer asks for a return (storefront plan §6, step 7), in the shop app: a delivered
 * website order of theirs, within the return window, units not already in a return, one waiting request
 * per order (also a database rule), up to 4 photos. Photos are checked and re-encoded (WebP, at most
 * 1,600 px a side, metadata such as the location stripped) before anything is saved; the request and its
 * photos are saved together. The admin app's worker then emails the owner.
 */

const PHOTO = {
  maxDimension: 1600,
  quality: 80,
  maxBytes: RETURN_REQUEST_LIMITS.maxPhotoBytes,
  maxPixels: RETURN_REQUEST_LIMITS.maxPhotoPixels,
} as const;

export const RETURN_REQUEST_MESSAGES = {
  notWebsite: "This order was not placed on the website. Please contact the shop about a return.",
  notDelivered: "A return can be asked for once the order is delivered.",
  tooLate: "The time to ask for a return of this order has passed.",
  alreadyAsked: "You have already asked for a return of this order. The shop will reply soon.",
  tooManyPhotos: `Add at most ${RETURN_REQUEST_LIMITS.maxPhotos} photos.`,
} as const;

/** POST /api/customer/orders/{id}/return-requests. */
export async function requestMyReturn(
  principal: CustomerPrincipal,
  orderId: string,
  input: ReturnRequestInput,
  photos: File[],
): Promise<CustomerReturnRequestDto> {
  if (photos.length > RETURN_REQUEST_LIMITS.maxPhotos) {
    throw new ValidationError(RETURN_REQUEST_MESSAGES.tooManyPhotos, [
      { path: "photos", message: RETURN_REQUEST_MESSAGES.tooManyPhotos },
    ]);
  }
  const view = await getMyOrder(principal, orderId);
  const customerId = principal.customerId!;
  if (!view.website) throw new BusinessRuleError(RETURN_REQUEST_MESSAGES.notWebsite);
  if (view.status !== "DELIVERED") throw new BusinessRuleError(RETURN_REQUEST_MESSAGES.notDelivered);
  if (view.returnRequests.some((request) => request.status === "PENDING")) {
    throw new BusinessRuleError(RETURN_REQUEST_MESSAGES.alreadyAsked);
  }
  if (!view.actions.returnWindowEndsAt) throw new BusinessRuleError(RETURN_REQUEST_MESSAGES.tooLate);
  const issues = input.items.flatMap((item, index) => {
    const line = view.items.find((candidate) => candidate.id === item.orderItemId);
    if (!line) return [{ path: `items.${index}.orderItemId`, message: "This item is not part of the order." }];
    if (item.quantity > line.returnableQuantity) {
      return [
        {
          path: `items.${index}.quantity`,
          message:
            line.returnableQuantity === 0
              ? `"${line.productName}" is already being returned.`
              : `At most ${line.returnableQuantity} of "${line.productName}" can be returned.`,
        },
      ];
    }
    return [];
  });
  if (issues.length > 0) throw new ValidationError(issues[0]!.message, issues);

  // Checked and re-encoded before anything is saved.
  const encoded: Awaited<ReturnType<typeof reencodeImage>>[] = [];
  for (const photo of photos) encoded.push(await reencodeImage(photo, PHOTO));

  const ctx: ServiceContext = { adminId: null, customerId, requestId: `return-request-${orderId}` };
  let requestId: string;
  try {
    requestId = await withTransaction(async (tx) => {
      const created = await tx.returnRequest.create({
        data: {
          orderId,
          customerId,
          reason: input.reason,
          details: input.details ?? null,
          items: input.items,
          openForOrderId: orderId,
        },
        select: { id: true },
      });
      if (encoded.length > 0) {
        await tx.returnRequestPhoto.createMany({
          data: encoded.map((photo) => ({
            returnRequestId: created.id,
            customerId,
            mimeType: "image/webp",
            width: photo.width,
            height: photo.height,
            sizeBytes: photo.bytes.byteLength,
            bytes: photo.bytes,
          })),
        });
      }
      const units = input.items.reduce((sum, item) => sum + item.quantity, 0);
      await recordAudit(tx, ctx, {
        action: "return_request.created",
        entityType: "return_request",
        entityId: created.id,
        summary: `Customer asked on the website to return ${units} unit(s) of order ${view.orderNumber}`,
        changes: { orderId, reason: input.reason, units, photos: encoded.length },
      });
      return created.id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new BusinessRuleError(RETURN_REQUEST_MESSAGES.alreadyAsked);
    throw error;
  }
  const after = await getMyOrder(principal, orderId);
  const request = after.returnRequests.find((candidate) => candidate.id === requestId);
  if (!request) throw new NotFoundError("Return request");
  return request;
}

/** GET …/return-requests/{requestId}/photos/{photoId}: one of the customer's own photos. */
export async function myReturnPhoto(
  principal: CustomerPrincipal,
  orderId: string,
  requestId: string,
  photoId: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  if (!principal.customerId) throw new NotFoundError("Photo");
  const photo = await db.returnRequestPhoto.findFirst({
    where: {
      id: photoId,
      returnRequestId: requestId,
      customerId: principal.customerId,
      returnRequest: { orderId },
    },
    select: { bytes: true, mimeType: true },
  });
  if (!photo) throw new NotFoundError("Photo");
  return { bytes: photo.bytes, contentType: photo.mimeType };
}
