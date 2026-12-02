/**
 * API access shared by the catalogue pages: query definitions, photo uploads and cache refreshes after
 * changes (client-safe; no React).
 */
import { queryOptions, type QueryClient } from "@tanstack/react-query";

import { apiGet, apiGetPage, apiUpload } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import type { CategoryDto } from "@/modules/categories/categories.types";
import type { ProductDetailDto } from "@/modules/products/products.types";

/** Response of POST /uploads. */
export interface UploadedImageDto {
  key: string;
  url: string;
  thumbnailKey: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  mimeType: string;
}

/** Uploads a photo (validated and converted by the server) and returns its storage key and URLs. */
export function uploadImage(file: File, purpose: "product" | "category" | "banner"): Promise<UploadedImageDto> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("purpose", purpose);
  return apiUpload<UploadedImageDto>("/uploads", formData);
}

/** API path of a product (or one of its sub-resources). */
export function productApiPath(productId: string, ...segments: string[]): string {
  return `/products/${[productId, ...segments].map(encodeURIComponent).join("/")}`;
}

export function productDetailQuery(productId: string) {
  return queryOptions({
    queryKey: queryKeys.products.detail(productId),
    queryFn: ({ signal }) => apiGet<ProductDetailDto>(productApiPath(productId), undefined, { signal }),
  });
}

/** Every non-archived category (pickers and filters); a saree shop has far fewer than 100. */
export const CATEGORY_OPTIONS_QUERY = { page: 1, pageSize: 100, sort: "displayOrder" } as const;

export function categoryOptionsQuery() {
  return queryOptions({
    queryKey: queryKeys.categories.list(CATEGORY_OPTIONS_QUERY),
    queryFn: ({ signal }) => apiGetPage<CategoryDto>("/categories", CATEGORY_OPTIONS_QUERY, { signal }),
    staleTime: 60_000,
  });
}

export function categoryDetailQuery(categoryId: string) {
  return queryOptions({
    queryKey: queryKeys.categories.detail(categoryId),
    queryFn: ({ signal }) =>
      apiGet<CategoryDto>(`/categories/${encodeURIComponent(categoryId)}`, undefined, { signal }),
  });
}

export interface RefreshProductOptions {
  /** Fresh product returned by the API: stored directly instead of refetching the detail. */
  product?: ProductDetailDto;
  /** Product whose detail must be refetched (variant/photo changes return partial data). */
  productId?: string;
  /** Category product counts may have changed (create, status changes, category moves). */
  categories?: boolean;
}

/**
 * Refreshes everything that shows product data after a change: the product itself, product lists and
 * order-form searches, inventory views and the dashboard. Resolves once visible data is up to date.
 */
export async function refreshProductData(queryClient: QueryClient, options: RefreshProductOptions = {}) {
  if (options.product) queryClient.setQueryData(queryKeys.products.detail(options.product.id), options.product);
  const tasks: Promise<void>[] = [
    queryClient.invalidateQueries({ queryKey: ["products", "list"] }),
    queryClient.invalidateQueries({ queryKey: ["products", "variant-search"] }),
    queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() }),
    queryClient.invalidateQueries({ queryKey: ["dashboard"] }),
  ];
  if (options.productId && !options.product) {
    tasks.push(queryClient.invalidateQueries({ queryKey: queryKeys.products.detail(options.productId) }));
  }
  if (options.categories) tasks.push(queryClient.invalidateQueries({ queryKey: queryKeys.categories.all() }));
  await Promise.all(tasks);
}

/** After a category change: category lists/pickers and product lists (they show category names). */
export async function refreshCategoryData(queryClient: QueryClient) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.categories.all() }),
    queryClient.invalidateQueries({ queryKey: queryKeys.products.all() }),
    queryClient.invalidateQueries({ queryKey: queryKeys.inventory.all() }),
  ]);
}
