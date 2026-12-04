"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Archive, ArchiveRestore, Pencil, Plus, SearchX, Tags } from "lucide-react";
import Link from "next/link";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { ImageThumb } from "@/components/shared/image-thumb";
import { CATEGORY_STATUS_LABELS } from "@/components/shared/labels";
import { PageHeader } from "@/components/shared/page-header";
import { StatusBadge } from "@/components/shared/status-badge";
import { DataTable } from "@/components/tables/data-table";
import { DataTableFilterSelect, DataTableToolbar } from "@/components/tables/data-table-toolbar";
import { SortableHeader } from "@/components/tables/sortable-header";
import { sortingChangeHandler, sortingFromParam, type SortMap } from "@/components/tables/sorting";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ROUTES } from "@/config/constants";
import type { CategoryStatus } from "@/generated/prisma/enums";
import { useListParams } from "@/hooks/use-list-params";
import { apiGetPage, apiSend, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { CATEGORY_SORTS, type CategorySort } from "@/modules/categories/categories.rules";
import type { CategoryDto } from "@/modules/categories/categories.types";

import { refreshCategoryData } from "../../_components/catalog-api";
import { formatCount, pickAllowed, sanitizeListQuery } from "../../_components/catalog-utils";
import { CategoryFormDialog } from "./category-form-dialog";

const CATEGORY_STATUSES: readonly CategoryStatus[] = ["ACTIVE", "INACTIVE", "ARCHIVED"];
const STATUS_FILTER_OPTIONS = CATEGORY_STATUSES.map((value) => ({ value, label: CATEGORY_STATUS_LABELS[value] }));
const DEFAULT_SORT: CategorySort = "displayOrder";

const SORT_MAP = {
  displayOrder: { id: "displayOrder", desc: false },
  name: { id: "name", desc: false },
  createdAt: { id: "createdAt", desc: true },
} satisfies SortMap<CategorySort>;

const QUERY_RULES = { status: CATEGORY_STATUSES, sort: CATEGORY_SORTS } as const;

type DialogState = { open: boolean; category: CategoryDto | null };

/** Categories page: list with search and status filter; create/edit in a dialog; archive and restore. */
export function CategoriesListPage() {
  const queryClient = useQueryClient();
  const list = useListParams<"status">({ filterKeys: ["status"], defaultSort: DEFAULT_SORT });
  const query = React.useMemo(() => sanitizeListQuery(list.query, QUERY_RULES), [list.query]);
  const categories = useQuery({
    queryKey: queryKeys.categories.list(query),
    queryFn: ({ signal }) => apiGetPage<CategoryDto>("/categories", query, { signal }),
    placeholderData: keepPreviousData,
  });
  const [dialog, setDialog] = React.useState<DialogState>({ open: false, category: null });
  const [archiveTarget, setArchiveTarget] = React.useState<CategoryDto | null>(null);
  const [archiveOpen, setArchiveOpen] = React.useState(false);

  const status = pickAllowed<CategoryStatus>(list.params.filters.status, CATEGORY_STATUSES);
  const sort = pickAllowed(list.params.sort, CATEGORY_SORTS) ?? DEFAULT_SORT;
  const sorting = sortingFromParam(sort, SORT_MAP);
  const onSortingChange = sortingChangeHandler(sorting, SORT_MAP, list.setSort);

  const restore = useMutation({
    mutationFn: (category: CategoryDto) =>
      apiSend<CategoryDto>("PATCH", `/categories/${encodeURIComponent(category.id)}`, { status: "ACTIVE" }),
    onSuccess: async (category) => {
      await refreshCategoryData(queryClient);
      toast.success(`Category ${category.name} restored`, { description: "It is active again." });
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  async function archive(category: CategoryDto) {
    await apiSend<CategoryDto>("POST", `/categories/${encodeURIComponent(category.id)}/archive`);
    await refreshCategoryData(queryClient);
    toast.success(`Category ${category.name} archived`, { description: "You can restore it at any time." });
  }

  const openEditor = React.useCallback((category: CategoryDto | null) => setDialog({ open: true, category }), []);
  const askArchive = React.useCallback((category: CategoryDto) => {
    setArchiveTarget(category);
    setArchiveOpen(true);
  }, []);

  const columns = React.useMemo<ColumnDef<CategoryDto>[]>(
    () => [
      {
        id: "name",
        accessorKey: "name",
        header: ({ column }) => <SortableHeader column={column} title="Category" />,
        meta: { cellClassName: "min-w-56 max-w-md" },
        cell: ({ row }) => {
          const category = row.original;
          return (
            <span className="flex min-w-0 items-center gap-3">
              <ImageThumb src={category.thumbnailUrl} alt="" size="md" />
              <span className="flex min-w-0 flex-col">
                <span className="font-medium break-words">{category.name}</span>
                {category.description ? (
                  <span className="text-xs break-words text-muted-foreground">{category.description}</span>
                ) : null}
              </span>
            </span>
          );
        },
      },
      {
        id: "slug",
        header: "Web address name",
        enableSorting: false,
        cell: ({ row }) => <span className="font-mono text-xs text-muted-foreground">{row.original.slug}</span>,
      },
      {
        id: "products",
        header: "Products",
        enableSorting: false,
        cell: ({ row }) => {
          const { productCount, activeProductCount, id, name } = row.original;
          if (productCount === 0) return <span className="text-muted-foreground">None</span>;
          return (
            <Link
              href={`${ROUTES.products}?categoryId=${encodeURIComponent(id)}`}
              className="flex flex-col rounded-sm underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <span className="font-medium tabular-nums">
                {formatCount(productCount)} product{productCount === 1 ? "" : "s"}
                <span className="sr-only"> in {name}</span>
              </span>
              <span className="text-xs text-muted-foreground">{formatCount(activeProductCount)} active</span>
            </Link>
          );
        },
      },
      {
        id: "displayOrder",
        accessorKey: "displayOrder",
        header: ({ column }) => <SortableHeader column={column} title="Order" />,
        meta: { align: "right" },
        cell: ({ row }) => <span className="tabular-nums">{formatCount(row.original.displayOrder)}</span>,
      },
      {
        id: "status",
        header: "Status",
        enableSorting: false,
        cell: ({ row }) => <StatusBadge kind="category" status={row.original.status} />,
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        meta: { align: "right" },
        cell: ({ row }) => {
          const category = row.original;
          if (category.status === "ARCHIVED") {
            const restoring = restore.isPending && restore.variables?.id === category.id;
            return (
              <Button variant="outline" size="sm" onClick={() => restore.mutate(category)} disabled={restore.isPending}>
                {restoring ? <Spinner aria-hidden="true" /> : <ArchiveRestore aria-hidden="true" />}
                Restore
                <span className="sr-only">{category.name}</span>
              </Button>
            );
          }
          return (
            <div className="flex items-center justify-end gap-1">
              <Button variant="outline" size="sm" onClick={() => openEditor(category)}>
                <Pencil aria-hidden="true" />
                Edit
                <span className="sr-only">{category.name}</span>
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground hover:text-destructive"
                onClick={() => askArchive(category)}
              >
                <Archive aria-hidden="true" />
                <span className="sr-only">Archive {category.name}</span>
              </Button>
            </div>
          );
        },
      },
    ],
    [askArchive, openEditor, restore],
  );

  const emptyState =
    list.params.page > 1 ? undefined : list.hasActiveFilters ? (
      <EmptyState
        bordered={false}
        icon={SearchX}
        title="No categories match"
        description="Try a different search or clear the filters."
        action={
          <Button variant="outline" onClick={list.reset}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState
        bordered={false}
        icon={Tags}
        title="No categories yet"
        description="Create categories such as Silk Sarees or Cotton Sarees to group your products."
        action={
          <Button onClick={() => openEditor(null)}>
            <Plus aria-hidden="true" />
            Create your first category
          </Button>
        }
      />
    );

  const target = archiveTarget;

  return (
    <>
      <PageHeader
        title="Categories"
        description="Group your sarees. Categories with a lower display order are listed first."
        breadcrumbs={[{ label: "Products", href: ROUTES.products }, { label: "Categories" }]}
        actions={
          <Button onClick={() => openEditor(null)}>
            <Plus aria-hidden="true" />
            Add category
          </Button>
        }
      />
      <div className="flex flex-col gap-4">
        <DataTableToolbar
          searchValue={list.params.search}
          onSearchChange={list.setSearch}
          searchPlaceholder="Search categories"
          searchLabel="Search categories by name"
          filters={
            <DataTableFilterSelect
              label="Status"
              value={status}
              onChange={(value) => list.setFilter("status", value)}
              options={STATUS_FILTER_OPTIONS}
              allLabel="Active and inactive"
            />
          }
          onReset={list.hasActiveFilters ? list.reset : undefined}
        />
        <DataTable
          columns={columns}
          data={categories.data?.data}
          meta={categories.data?.meta}
          isLoading={categories.isPending}
          isFetching={categories.isFetching && categories.isPlaceholderData}
          isError={categories.isError}
          error={categories.error}
          onRetry={() => void categories.refetch()}
          emptyState={emptyState}
          onPageChange={list.setPage}
          onPageSizeChange={list.setPageSize}
          sorting={sorting}
          onSortingChange={onSortingChange}
          getRowId={(category) => category.id}
          onRowClick={openEditor}
          // Archived categories open no editor (restore them from their menu): they must not look clickable.
          isRowClickable={(category) => category.status !== "ARCHIVED"}
          rowClassName={(category) => (category.status === "ARCHIVED" ? "text-muted-foreground" : undefined)}
          label="Categories"
        />
      </div>

      <CategoryFormDialog
        open={dialog.open}
        category={dialog.category}
        onOpenChange={(open) => setDialog((current) => ({ ...current, open }))}
      />
      <ConfirmDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        title={`Archive category ${target?.name ?? ""}?`}
        description={
          target && target.activeProductCount > 0
            ? `It still has ${formatCount(target.activeProductCount)} active product${target.activeProductCount === 1 ? "" : "s"}. A category can only be archived once its products are moved to another category or deactivated.`
            : "It will be hidden and can't be chosen for products. Products already in it keep it. You can restore it at any time."
        }
        confirmLabel="Archive category"
        pendingLabel="Archiving…"
        destructive
        onConfirm={async () => {
          if (target) await archive(target);
        }}
      />
    </>
  );
}
