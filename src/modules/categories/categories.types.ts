/**
 * DTOs returned by the categories service (plain JSON-friendly objects; dates are ISO-8601 strings).
 */
import type { CategoryStatus } from "@/generated/prisma/enums";

/** A category as returned by `GET /categories`, `GET /categories/{id}` and the write endpoints. */
export interface CategoryDto {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  /** Storage key of the image (uploaded with purpose "category"), or null. */
  imageKey: string | null;
  /** Public URL of the image (null when there is no image). */
  imageUrl: string | null;
  /** Public URL of the 400 px thumbnail (null when there is no image). */
  thumbnailUrl: string | null;
  displayOrder: number;
  status: CategoryStatus;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Products in this category that are not archived (DRAFT, ACTIVE or INACTIVE). */
  productCount: number;
  /** ACTIVE products in this category; archiving is refused while this is above zero. */
  activeProductCount: number;
}

/** Category picker option (product forms): every non-archived category. */
export interface CategoryOptionDto {
  id: string;
  name: string;
  /** ACTIVE or INACTIVE. */
  status: CategoryStatus;
}
