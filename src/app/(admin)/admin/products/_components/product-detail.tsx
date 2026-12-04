"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, CirclePause, CirclePlay, PackageSearch, Star, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DateText, DateTimeText } from "@/components/shared/date-time-text";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorState } from "@/components/shared/error-state";
import { PageHeader } from "@/components/shared/page-header";
import { CardSkeleton, PageHeaderSkeleton } from "@/components/shared/skeletons";
import { StatusBadge } from "@/components/shared/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ROUTES } from "@/config/constants";
import { apiSend, getErrorMessage, isApiError } from "@/lib/http/client";
import type { ProductDetailDto } from "@/modules/products/products.types";

import { productApiPath, productDetailQuery, refreshProductData } from "./catalog-api";
import { EditProductForm } from "./edit-product-form";
import { ProductImages } from "./product-images";
import { ProductVariants } from "./product-variants";
import { StockSummary } from "./stock-summary";
import { useQueryTab } from "./use-catalog-hooks";

const TABS = ["details", "images", "variants"] as const;
type ProductTab = (typeof TABS)[number];

/** Product page: header with status actions, stock summary and Details / Photos / Variants tabs. */
export function ProductDetailPage({ productId }: { productId: string }) {
  const query = useQuery(productDetailQuery(productId));
  const product = query.data;

  if (query.isPending) return <ProductDetailSkeleton />;
  // Only a failed first load replaces the page. When a later refresh fails, the product loaded before
  // stays on screen (with any unsaved edits in its forms) and a notice offers to try again.
  if (!product) {
    if (isApiError(query.error, "NOT_FOUND")) {
      return (
        <EmptyState
          icon={PackageSearch}
          titleAs="h1"
          title="This product could not be found"
          description="It may have been removed, or the link may be wrong."
          action={
            <Button asChild>
              <Link href={ROUTES.products}>Go to all products</Link>
            </Button>
          }
        />
      );
    }
    return (
      <ErrorState
        titleAs="h1"
        title="This product could not be loaded"
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
        actions={
          <Button variant="ghost" asChild>
            <Link href={ROUTES.products}>Back to products</Link>
          </Button>
        }
      />
    );
  }
  return (
    <ProductDetailView
      product={product}
      refreshError={query.isError ? query.error : null}
      onRetry={() => void query.refetch()}
      retrying={query.isFetching}
    />
  );
}

function ProductDetailView({
  product,
  refreshError,
  onRetry,
  retrying,
}: {
  product: ProductDetailDto;
  /** Error of the last background refresh (the shown product is then the one loaded before). */
  refreshError: unknown;
  onRetry: () => void;
  retrying: boolean;
}) {
  const [tab, setTab] = useQueryTab<ProductTab>("tab", TABS, "details");
  const variantCount = product.hasVariants ? product.variants.filter((v) => v.status !== "ARCHIVED").length : 0;

  return (
    <>
      <PageHeader
        title={product.name}
        back={{ href: ROUTES.products, label: "All products" }}
        breadcrumbs={[{ label: "Products", href: ROUTES.products }, { label: product.name }]}
        meta={
          <>
            <StatusBadge kind="product" status={product.status} />
            {product.isFeatured ? (
              <Badge variant="outline" className="gap-1 border-amber-200 bg-amber-50 text-amber-800">
                <Star className="fill-current" aria-hidden="true" />
                Featured
              </Badge>
            ) : null}
          </>
        }
        description={
          <div className="flex flex-col gap-0.5">
            <span>
              <span className="font-mono text-foreground">{product.productCode}</span> · SKU{" "}
              <span className="font-mono">{product.sku}</span> · {product.category.name}
            </span>
            <span className="text-xs">
              Added <DateText value={product.createdAt} /> · Last updated <DateTimeText value={product.updatedAt} />
            </span>
          </div>
        }
        actions={<ProductStatusActions product={product} />}
      />

      {refreshError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-2.5 text-sm text-destructive"
        >
          <span>
            {getErrorMessage(refreshError, "The latest details of this saree could not be loaded.")} Showing the details
            loaded earlier.
          </span>
          <Button variant="outline" size="sm" className="bg-card" onClick={onRetry} disabled={retrying}>
            Try again
          </Button>
        </div>
      ) : null}

      {product.category.status === "ARCHIVED" && product.status !== "ARCHIVED" ? (
        <p
          role="note"
          className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          The category &ldquo;{product.category.name}&rdquo; is archived. Move this saree to another category on the
          Details tab before activating it.
        </p>
      ) : null}

      <StockSummary product={product} />

      <Tabs value={tab} onValueChange={(value) => setTab(value as ProductTab)} className="gap-4">
        <TabsList className="w-full sm:w-fit">
          <TabsTrigger value="details" className="px-3">
            Details
          </TabsTrigger>
          <TabsTrigger value="images" className="px-3">
            Photos
            <span className="text-xs text-muted-foreground tabular-nums">{product.images.length}</span>
          </TabsTrigger>
          <TabsTrigger value="variants" className="px-3">
            Variants
            {variantCount > 0 ? (
              <span className="text-xs text-muted-foreground tabular-nums">{variantCount}</span>
            ) : null}
          </TabsTrigger>
        </TabsList>
        {/* Kept mounted so unsaved edits, and photo uploads still in progress, survive switching tabs. */}
        <TabsContent value="details" forceMount className="data-[state=inactive]:hidden">
          <EditProductForm product={product} />
        </TabsContent>
        <TabsContent value="images" forceMount className="data-[state=inactive]:hidden">
          <ProductImages product={product} />
        </TabsContent>
        <TabsContent value="variants">
          <ProductVariants product={product} />
        </TabsContent>
      </Tabs>
    </>
  );
}

type StatusAction = "activate" | "deactivate" | "restore";

const STATUS_ACTIONS: Record<StatusAction, { status: "ACTIVE" | "INACTIVE"; success: string; description: string }> = {
  activate: { status: "ACTIVE", success: "Product activated", description: "It can now be added to orders." },
  deactivate: {
    status: "INACTIVE",
    success: "Product deactivated",
    description: "It is hidden from customers. You can still add it to orders yourself.",
  },
  restore: {
    status: "INACTIVE",
    success: "Product restored",
    description: "It is inactive for now — activate it when you are ready to sell it.",
  },
};

function ProductStatusActions({ product }: { product: ProductDetailDto }) {
  const queryClient = useQueryClient();
  const changeStatus = useMutation({
    mutationFn: (action: StatusAction) =>
      apiSend<ProductDetailDto>("PATCH", productApiPath(product.id), { status: STATUS_ACTIONS[action].status }),
    onSuccess: async (updated, action) => {
      await refreshProductData(queryClient, { product: updated, categories: true });
      toast.success(STATUS_ACTIONS[action].success, { description: STATUS_ACTIONS[action].description });
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  async function archive() {
    const updated = await apiSend<ProductDetailDto>("POST", productApiPath(product.id, "archive"));
    await refreshProductData(queryClient, { product: updated, categories: true });
    toast.success("Product archived", { description: "Its order history is kept. You can restore it at any time." });
  }

  const pendingAction = changeStatus.isPending ? changeStatus.variables : null;
  const busy = changeStatus.isPending;

  if (product.status === "ARCHIVED") {
    return (
      <Button onClick={() => changeStatus.mutate("restore")} disabled={busy}>
        {pendingAction === "restore" ? <Spinner aria-hidden="true" /> : <ArchiveRestore aria-hidden="true" />}
        {pendingAction === "restore" ? "Restoring…" : "Restore"}
      </Button>
    );
  }

  return (
    <>
      {product.status === "ACTIVE" ? (
        <Button variant="outline" onClick={() => changeStatus.mutate("deactivate")} disabled={busy}>
          {pendingAction === "deactivate" ? <Spinner aria-hidden="true" /> : <CirclePause aria-hidden="true" />}
          {pendingAction === "deactivate" ? "Deactivating…" : "Deactivate"}
        </Button>
      ) : (
        <Button onClick={() => changeStatus.mutate("activate")} disabled={busy}>
          {pendingAction === "activate" ? <Spinner aria-hidden="true" /> : <CirclePlay aria-hidden="true" />}
          {pendingAction === "activate" ? "Activating…" : "Activate"}
        </Button>
      )}
      <ConfirmDialog
        trigger={
          <Button variant="outline" disabled={busy}>
            <Archive aria-hidden="true" />
            Archive
          </Button>
        }
        title={`Archive ${product.name}?`}
        description="It will be hidden from your product list and can't be added to new orders. Past orders keep it, and you can restore it at any time. Nothing is deleted."
        confirmLabel="Archive product"
        pendingLabel="Archiving…"
        destructive
        onConfirm={archive}
      />
    </>
  );
}

function ProductDetailSkeleton() {
  return (
    <div className="flex flex-col gap-6" role="status" aria-label="Loading product">
      <PageHeaderSkeleton />
      <CardSkeleton lines={2} />
      <Skeleton className="h-8 w-64" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex flex-col gap-6">
          <CardSkeleton lines={5} />
          <CardSkeleton lines={4} />
        </div>
        <CardSkeleton lines={3} />
      </div>
    </div>
  );
}
