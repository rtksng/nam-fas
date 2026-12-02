/**
 * Column `meta` options understood by `DataTable` (TanStack Table module augmentation):
 *
 * ```ts
 * { accessorKey: "grandTotal", header: "Total", meta: { align: "right" }, cell: ({ getValue }) => <Money value={getValue<number>()} /> }
 * ```
 */
import type { RowData } from "@tanstack/react-table";

declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- must match TanStack's generic signature
  interface ColumnMeta<TData extends RowData, TValue> {
    /** Cell and header alignment (use "right" for money and quantities). */
    align?: "left" | "center" | "right";
    /** Extra classes for the body cells of this column. */
    cellClassName?: string;
    /** Extra classes for the header cell. */
    headerClassName?: string;
    /** Header text for screen readers when the header renders something non-textual. */
    srLabel?: string;
  }
}

export {};
