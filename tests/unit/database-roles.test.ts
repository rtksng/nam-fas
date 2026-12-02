import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  APPEND_ONLY_TABLES,
  NO_DELETE_TABLES,
  passwordFromUrl,
  ROLES,
  scramVerifier,
  STORE_COLUMN_READS,
  STORE_COLUMN_WRITES,
  STORE_TABLE_RIGHTS,
  urlWithCredentials,
} from "../../scripts/db/roles.mjs";
import { ownerUrlFor, withCredentialsOf } from "../helpers/database-urls";

const MIGRATIONS = path.resolve(import.meta.dirname, "../../prisma/migrations");

function migrationSql(): string {
  return readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => readFileSync(path.join(MIGRATIONS, entry.name, "migration.sql"), "utf8"))
    .join("\n");
}

function tablesMatching(pattern: RegExp): string[] {
  return [...migrationSql().matchAll(pattern)].map((match) => match[1]!).sort();
}

describe("database user rights", () => {
  it("withhold UPDATE and DELETE exactly where an immutability trigger refuses them", () => {
    expect([...APPEND_ONLY_TABLES].sort()).toEqual(
      tablesMatching(/CREATE TRIGGER \w+ BEFORE UPDATE OR DELETE ON "?(\w+)"?/g),
    );
  });

  it("withhold DELETE exactly where a no-delete trigger refuses it", () => {
    expect([...NO_DELETE_TABLES].sort()).toEqual(
      tablesMatching(
        /CREATE TRIGGER \w+ BEFORE DELETE ON (\w+) FOR EACH ROW EXECUTE FUNCTION reject_modification\(\)/g,
      ),
    );
  });

  it("give the shop app's user row rights on named tables only, never on the admin's data", () => {
    const created = new Set(tablesMatching(/CREATE TABLE "(\w+)"/g));
    for (const [table, rights] of Object.entries(STORE_TABLE_RIGHTS)) {
      expect(created.has(table), table).toBe(true);
      expect(rights.length, table).toBeGreaterThan(0);
      for (const right of rights) expect(["SELECT", "INSERT", "UPDATE", "DELETE"], table).toContain(right);
      expect(
        APPEND_ONLY_TABLES.includes(table) && rights.some((right) => right !== "SELECT" && right !== "INSERT"),
      ).toBe(false);
    }
    for (const table of [
      "admins",
      "admin_recovery_codes",
      "admin_login_steps",
      "admin_sessions",
      "business_settings",
      "audit_logs",
      "email_messages",
    ]) {
      expect(STORE_TABLE_RIGHTS, table).not.toHaveProperty(table);
    }
  });

  it("let the shop app's user read listed catalog columns only, never costs, codes, stock counts or addresses", () => {
    const sql = migrationSql();
    const created = new Set(tablesMatching(/CREATE TABLE "(\w+)"/g));
    for (const [table, columns] of Object.entries(STORE_COLUMN_READS)) {
      expect(created.has(table), table).toBe(true);
      expect(STORE_TABLE_RIGHTS, table).not.toHaveProperty(table);
      expect(new Set(columns).size, table).toBe(columns.length);
      for (const column of columns) expect(sql.includes(`"${column}"`), `${table}.${column}`).toBe(true);
    }
    const never: Record<string, string[]> = {
      products: ["cost_price", "product_code", "sku", "tags", "tax_rate_bps", "hsn_code", "archived_at"],
      product_variants: ["cost_price", "sku", "archived_at"],
      inventory: ["physical_quantity", "reserved_quantity", "damaged_quantity", "low_stock_threshold"],
      business_settings: [
        "business_address",
        "pickup_address",
        "email_notifications",
        "invoice_prefix",
        "default_low_stock_threshold",
        "unpaid_hold_minutes",
      ],
    };
    for (const [table, columns] of Object.entries(never)) {
      const allowed: readonly string[] = STORE_COLUMN_READS[table as keyof typeof STORE_COLUMN_READS];
      for (const column of columns) expect(allowed, `${table}.${column}`).not.toContain(column);
    }
    // Customers: contacts only (and whether the account was deleted: the database's guards check it),
    // never the admin's notes.
    expect(STORE_COLUMN_READS.customers).toEqual(["id", "name", "phone", "email", "account_deleted_at"]);
    // Orders: the customer's own view only (website checkout), never the cost, notes, tax or phone check.
    for (const column of [
      "total_cost",
      "internal_notes",
      "tax_total",
      "billing_address",
      "phone_check_required",
      "phone_checked_by",
    ]) {
      expect(STORE_COLUMN_READS.orders, `orders.${column}`).not.toContain(column);
    }
    for (const column of ["unit_cost", "sku", "hsn_code", "tax_rate_bps", "taxable_value", "tax_amount"]) {
      expect(STORE_COLUMN_READS.order_items, `order_items.${column}`).not.toContain(column);
    }
    expect(STORE_COLUMN_READS.order_requests).not.toContain("payload");
    for (const table of ["admins", "admin_sessions", "payments", "email_messages", "audit_logs"]) {
      expect(STORE_COLUMN_READS, table).not.toHaveProperty(table);
    }
  });

  it("let the shop app's user add or change named columns only, never the admin's notes", () => {
    const sql = migrationSql();
    const created = new Set(tablesMatching(/CREATE TABLE "(\w+)"/g));
    for (const [table, rights] of Object.entries(STORE_COLUMN_WRITES)) {
      expect(created.has(table), table).toBe(true);
      expect(STORE_TABLE_RIGHTS, table).not.toHaveProperty(table);
      for (const [right, columns] of Object.entries(rights)) {
        expect(["INSERT", "UPDATE"], `${table} ${right}`).toContain(right);
        for (const column of columns as readonly string[]) {
          expect(sql.includes(`"${column}"`), `${table}.${column}`).toBe(true);
        }
      }
    }
    const customers = STORE_COLUMN_WRITES.customers;
    expect([...customers.INSERT, ...customers.UPDATE]).not.toContain("notes");
    expect(customers.UPDATE).not.toContain("id");
    expect(STORE_COLUMN_WRITES.email_messages.INSERT).not.toContain("order_id");
    expect(STORE_COLUMN_WRITES.email_messages.INSERT).not.toContain("requested_by");
    // What the guards in the database add: the shop may queue sign-in codes and log customers' own changes.
    expect(sql).toContain("CREATE TRIGGER email_messages_shop_guard BEFORE INSERT");
    expect(sql).toContain("CREATE TRIGGER audit_logs_shop_guard BEFORE INSERT");
  });

  it("store passwords as SCRAM-SHA-256 verifiers with a fresh salt", () => {
    const first = scramVerifier("a-long-enough-password-1");
    expect(first).toMatch(/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/);
    expect(first).not.toContain("a-long-enough-password-1");
    expect(scramVerifier("a-long-enough-password-1")).not.toBe(first);
    expect(() => scramVerifier("short")).toThrow();
    expect(() => scramVerifier("has a space in it here")).toThrow();
  });

  it("build connection URLs per user without changing host, database or parameters", () => {
    const base = "postgresql://saree_app:old@db.internal:5432/saree?schema=public&sslmode=require";
    const owner = urlWithCredentials(base, ROLES.owner, "new-pass_word", "saree");
    expect(owner).toBe("postgresql://saree_owner:new-pass_word@db.internal:5432/saree?schema=public&sslmode=require");
    expect(passwordFromUrl(owner, ROLES.owner)).toBe("new-pass_word");
    expect(passwordFromUrl(owner, ROLES.app)).toBeNull();
    expect(passwordFromUrl("not a url", ROLES.app)).toBeNull();
  });

  it("prepare test databases as their owner, on the test database itself", () => {
    const test = "postgresql://saree_app:a@localhost:5433/saree_test_area?schema=public";
    const migration = "postgresql://saree_owner:b@localhost:5433/saree_dev?schema=public";
    expect(ownerUrlFor(test, migration)).toBe(
      "postgresql://saree_owner:b@localhost:5433/saree_test_area?schema=public",
    );
    expect(ownerUrlFor(test, undefined)).toBe(test);
    expect(withCredentialsOf(test, migration)).toContain("/saree_test_area?");
  });
});
