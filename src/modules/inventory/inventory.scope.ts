import "server-only";

import { Prisma } from "@/generated/prisma/client";

/**
 * Which stock rows each figure covers (the owner's choice, 30 Nov 2026), for queries over
 * `inventory i JOIN product_variants v JOIN products p`. Stock overview, the dashboard and the stock list
 * share these, so their numbers always agree.
 */

/**
 * Everything still on the shelf: items that are not archived, paused (inactive) ones included. Unit
 * totals and the stock value at cost use it: paused sarees are still money tied up in stock.
 */
export const ON_SHELF = Prisma.sql`p.status <> 'ARCHIVED' AND v.status <> 'ARCHIVED'`;

/**
 * Items on sale: an active product and an active variant. The low-stock and out-of-stock counts and
 * lists use it: a paused item running low needs no restocking.
 */
export const ON_SALE = Prisma.sql`p.status = 'ACTIVE' AND v.status = 'ACTIVE'`;
