import "server-only";

import type { ServiceContext } from "@/lib/api/handler";
import type { Db } from "@/lib/db";
import { logger } from "@/lib/logger";

/**
 * Lightweight internal activity log for critical operations. Entries are immutable (DB trigger).
 * Never pass passwords, tokens, credentials or unnecessary customer PII in `summary` or `changes`.
 */

export type AuditAction =
  | "auth.login"
  | "auth.login_failed"
  | "auth.logout"
  | "auth.password_changed"
  | "auth.two_factor_enabled"
  | "auth.two_factor_disabled"
  | "auth.two_factor_failed"
  | "auth.recovery_code_used"
  | "auth.recovery_codes_regenerated"
  | "category.created"
  | "category.updated"
  | "category.archived"
  | "product.created"
  | "product.updated"
  | "product.price_changed"
  | "product.archived"
  | "variant.created"
  | "variant.updated"
  | "variant.archived"
  | "product_image.added"
  | "product_image.updated"
  | "product_image.deleted"
  | "inventory.adjusted"
  | "inventory.threshold_changed"
  | "customer.created"
  | "customer.updated"
  | "customer.account_linked"
  | "customer.account_deleted"
  | "order.created"
  | "order.updated"
  | "order.status_changed"
  | "order.cancelled"
  | "order.phone_checked"
  | "order.placed_online"
  | "order.payment_expired"
  | "order.return_created"
  | "order.return_received"
  | "order.return_cancelled"
  | "return_request.created"
  | "return_request.approved"
  | "return_request.declined"
  | "payment.recorded"
  | "payment.voided"
  | "refund.recorded"
  | "refund.requested"
  | "refund.failed"
  | "payment.not_recorded"
  | "payment_link.created"
  | "payment_link.failed"
  | "payment_link.cancelled"
  | "payment_link.expired"
  | "payment_link.paid"
  | "razorpay.reconciled"
  | "cod.collected"
  | "cod.settlement_updated"
  | "shipment.created"
  | "shipment.updated"
  | "shipment.cancelled"
  | "shipment.status_changed"
  | "shipment.booking_reconciled"
  | "invoice.issued"
  | "invoice.cancelled"
  | "settings.updated"
  | "settings.shop_rules_updated"
  | "email.settings_updated"
  | "email.resent"
  | "email.test_sent"
  | "home_banner.created"
  | "home_banner.updated"
  | "home_banner.deleted"
  | "home_banner.reordered";

export type AuditEntityType =
  | "admin"
  | "category"
  | "product"
  | "variant"
  | "product_image"
  | "inventory"
  | "customer"
  | "order"
  | "order_return"
  | "return_request"
  | "payment"
  | "refund"
  | "gateway_refund"
  | "payment_link"
  | "reconciliation"
  | "cod_settlement"
  | "shipment"
  | "invoice"
  | "settings"
  | "email"
  | "home_banner";

export interface AuditEntry {
  action: AuditAction;
  entityType: AuditEntityType;
  entityId?: string | null;
  summary: string;
  changes?: Record<string, { from: unknown; to: unknown }> | Record<string, unknown> | null;
}

const FORBIDDEN_KEYS = /pass(word)?|hash|secret|token|credential|api[-_]?key|cookie|authorization/i;

function sanitize(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "object")
    return typeof value === "string" && value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (depth > 4) return "[Truncated]";
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitize(item, depth + 1));
  const output: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.test(key)) continue;
    output[key] = sanitize(inner, depth + 1);
  }
  return output;
}

/** Writes an audit entry using the given client (pass the transaction client to keep it atomic). */
export async function recordAudit(client: Db, ctx: ServiceContext, entry: AuditEntry): Promise<void> {
  // createMany writes without reading the row back, so the shop app's database user can add entries
  // without being able to read any.
  await client.auditLog.createMany({
    data: [
      {
        adminId: ctx.adminId,
        customerId: ctx.adminId ? null : (ctx.customerId ?? null),
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId ?? null,
        summary: entry.summary.slice(0, 500),
        changes: entry.changes ? (sanitize(entry.changes) as object) : undefined,
        ipAddress: entry.action.startsWith("auth.") ? (ctx.ipAddress ?? null) : null,
      },
    ],
  });
}

/** Best-effort audit outside a transaction (failures are logged, never thrown). */
export async function recordAuditSafe(client: Db, ctx: ServiceContext, entry: AuditEntry): Promise<void> {
  try {
    await recordAudit(client, ctx, entry);
  } catch (error) {
    logger.warn("audit write failed", { requestId: ctx.requestId, action: entry.action, error });
  }
}

/**
 * Builds `{ field: { from, to } }` for fields whose values differ (deep-compared via JSON).
 * Only the listed fields are considered, which keeps PII and secrets out by construction.
 */
export function diffFields<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
  fields: readonly (keyof T & string)[],
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of fields) {
    if (!(field in after)) continue;
    const from = before[field];
    const to = after[field];
    if (JSON.stringify(sanitize(from)) !== JSON.stringify(sanitize(to))) {
      changes[field] = { from: sanitize(from), to: sanitize(to) };
    }
  }
  return changes;
}
