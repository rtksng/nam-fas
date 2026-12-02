/**
 * Database users (docs/security-plan.md 3.3). Four login roles instead of one that does everything:
 *
 *   saree_owner   owns the database and every table; used only for migrations, restores and grants
 *   saree_app     the admin app: reads and writes rows. It cannot change or drop tables, switch the
 *                 protective triggers off, TRUNCATE, read the migration history, or update/delete the
 *                 rows of the history tables
 *   saree_backup  read-only, for pg_dump
 *   saree_store   the shop app (APP_SURFACE=store, docs/storefront-plan.md): only the rights named in
 *                 STORE_TABLE_RIGHTS (table by table), STORE_COLUMN_READS and STORE_COLUMN_WRITES
 *                 (column by column). Tables and columns made by later migrations stay closed to it until
 *                 a storefront step names them there
 *
 * The app's rights mirror the database's own triggers (prisma/migrations/*_integrity_constraints):
 * rows of APPEND_ONLY_TABLES never change, rows of NO_DELETE_TABLES are never deleted. The triggers
 * already refuse; without the right the app cannot even try, and since it does not own the tables it
 * cannot switch the triggers off. Tables created by later migrations get the same rights automatically
 * (default privileges); `applyPrivileges` re-applies the table-specific limits after migrations and
 * restores (`pnpm db:grants`, run by `pnpm db:deploy`).
 *
 * Used by scripts/db/local-postgres.mjs (local cluster), setup-roles.mjs (`pnpm db:roles`, a server) and
 * grants.mjs (`pnpm db:grants`). Needs only the `pg` driver.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

import pg from "pg";

export const ROLES = Object.freeze({
  owner: "saree_owner",
  app: "saree_app",
  backup: "saree_backup",
  store: "saree_store",
});

/**
 * Everything the shop app's user may do (no default privileges: a new table is closed to it). Each
 * storefront step adds what it needs here, and nothing about the admin, its sessions or its settings is
 * ever listed.
 */
export const STORE_TABLE_RIGHTS = Object.freeze({
  // Webhooks are stored on arrival (INSERT … ON CONFLICT DO NOTHING); the admin app reads and handles
  // them, so the shop app cannot even read back what it stored.
  webhook_events: Object.freeze(["INSERT"]),
  // The rate limits both apps share: count, read, give back, and clean up expired windows.
  rate_limit_buckets: Object.freeze(["SELECT", "INSERT", "UPDATE", "DELETE"]),
  // Website customer accounts (Better Auth): the shop app runs them.
  customer_users: Object.freeze(["SELECT", "INSERT", "UPDATE", "DELETE"]),
  customer_sessions: Object.freeze(["SELECT", "INSERT", "UPDATE", "DELETE"]),
  customer_accounts: Object.freeze(["SELECT", "INSERT", "UPDATE", "DELETE"]),
  customer_verifications: Object.freeze(["SELECT", "INSERT", "UPDATE", "DELETE"]),
  customer_rate_limits: Object.freeze(["SELECT", "INSERT", "UPDATE", "DELETE"]),
  // A customer's own saved addresses.
  customer_addresses: Object.freeze(["SELECT", "INSERT", "UPDATE", "DELETE"]),
  // Website return requests: filed (and read back) by the shop app, decided by the admin app only
  // (insert guard: the customer's own order, a website customer, PENDING).
  return_requests: Object.freeze(["SELECT", "INSERT"]),
  // Their photos: added with the request, shown to that customer, deleted with the account.
  return_request_photos: Object.freeze(["SELECT", "INSERT", "DELETE"]),
});

/**
 * Columns the shop app's user may add (INSERT) or change (UPDATE) without reading the table: its
 * customers (name, phone and email only: never the admin's notes; marking a deleted account, which
 * clears those notes through a trigger), audit entries for customers' own changes, sign-in codes queued
 * in the email outbox (the admin app sends them), and the order requests the admin app carries out
 * (website checkout; the shop app may only give up on one nobody started).
 */
export const STORE_COLUMN_WRITES = Object.freeze({
  customers: Object.freeze({
    INSERT: Object.freeze(["id", "name", "phone", "email", "created_at", "updated_at"]),
    UPDATE: Object.freeze(["name", "phone", "email", "updated_at", "account_deleted_at"]),
  }),
  audit_logs: Object.freeze({
    INSERT: Object.freeze([
      "id",
      "admin_id",
      "customer_id",
      "action",
      "entity_type",
      "entity_id",
      "summary",
      "changes",
      "ip_address",
      "created_at",
    ]),
  }),
  // Prisma fills in every default itself (attempts = 0 too), so those columns are named in its insert.
  email_messages: Object.freeze({
    INSERT: Object.freeze([
      "id",
      "type",
      "status",
      "to_email",
      "payload",
      "dedupe_key",
      "attempts",
      "next_attempt_at",
      "created_at",
      "updated_at",
    ]),
  }),
  order_requests: Object.freeze({
    INSERT: Object.freeze([
      "id",
      "kind",
      "account_id",
      "customer_id",
      "idempotency_key",
      "request_hash",
      "payload",
      "status",
      "order_id",
      "attempts",
      "created_at",
    ]),
    UPDATE: Object.freeze(["status", "processed_at"]),
  }),
});

/**
 * Columns the shop app's user may read (column privileges): the public catalog (src/modules/catalog)
 * and nothing beside it. Never cost prices, SKUs, product codes, physical, reserved or damaged stock,
 * tax details, the shop's addresses or its email switches. Ids and the columns relations join on are
 * listed because Prisma reads them to stitch the results together.
 */
export const STORE_COLUMN_READS = Object.freeze({
  catalog_state: Object.freeze(["id", "version"]),
  business_settings: Object.freeze([
    "id",
    "shop_name",
    "logo_key",
    "business_email",
    "business_phone",
    "whatsapp_number",
    "gst_registered",
    "gstin",
    "default_shipping_charge",
    "cod_enabled",
    "cod_fee",
    "free_shipping_from",
    "cod_max_order_total",
    "return_window_days",
    "few_left_at",
  ]),
  categories: Object.freeze(["id", "name", "slug", "description", "image_key", "display_order", "status"]),
  // The home page slideshow (active banners only are shown).
  home_banners: Object.freeze([
    "id",
    "title",
    "subtitle",
    "image_key",
    "link_url",
    "button_label",
    "sort_order",
    "is_active",
  ]),
  // Customer accounts link to customers by verified email: the shop reads contacts, never the notes.
  // account_deleted_at: the link guard checks it (a deleted account's customer is never linked again).
  customers: Object.freeze(["id", "name", "phone", "email", "account_deleted_at"]),
  products: Object.freeze([
    "id",
    "name",
    "slug",
    "category_id",
    "short_description",
    "description",
    "status",
    "is_featured",
    "fabric",
    "saree_type",
    "color",
    "pattern",
    "design",
    "weaving_type",
    "border_type",
    "pallu_design",
    "work_type",
    "occasions",
    "saree_length_cm",
    "saree_width_cm",
    "has_blouse_piece",
    "blouse_piece_details",
    "wash_care",
    "country_of_origin",
    "additional_specs",
    "mrp",
    "selling_price",
    "discount_type",
    "discount_value",
    "final_price",
    "created_at",
  ]),
  product_variants: Object.freeze([
    "id",
    "product_id",
    "name",
    "is_default",
    "color",
    "pattern",
    "design",
    "selling_price",
    "status",
    "sort_order",
  ]),
  product_images: Object.freeze([
    "id",
    "product_id",
    "variant_id",
    "storage_key",
    "thumbnail_key",
    "alt_text",
    "width",
    "height",
    "sort_order",
    "created_at",
  ]),
  inventory: Object.freeze(["id", "variant_id", "product_id", "available_quantity"]),
  // Website checkout: the answers to the shop app's order requests, and the customer's own orders as the
  // customer sees them (never the cost, SKU, tax detail, internal note or phone check).
  order_requests: Object.freeze([
    "id",
    "kind",
    "account_id",
    "customer_id",
    "idempotency_key",
    "request_hash",
    "status",
    "result",
    "order_id",
    "created_at",
    "processed_at",
  ]),
  orders: Object.freeze([
    "id",
    "order_number",
    "customer_id",
    "customer_name",
    "customer_phone",
    "customer_email",
    "shipping_address",
    "source",
    "status",
    "payment_status",
    "payment_mode",
    "items_subtotal",
    "order_discount_amount",
    "shipping_charge",
    "cod_fee",
    "grand_total",
    "amount_paid",
    "amount_refunded",
    "customer_notes",
    "placed_at",
    "confirmed_at",
    "packed_at",
    "shipped_at",
    "delivered_at",
    "cancelled_at",
    "returned_at",
    "gateway_order_id",
    "payment_due_at",
    "payment_expired_at",
  ]),
  order_items: Object.freeze([
    "id",
    "order_id",
    "product_name",
    "variant_name",
    "quantity",
    "unit_mrp",
    "unit_final_price",
    "line_total",
  ]),
  // "My orders": returns as the customer sees them (never the owner's reason or notes), the delivery
  // (courier, tracking number and link), the customer's own invoices (the stored snapshot, rendered as
  // the PDF they download) and refunds on their way.
  order_returns: Object.freeze(["id", "order_id", "type", "status", "requested_at", "received_at", "cancelled_at"]),
  order_return_items: Object.freeze(["id", "return_id", "order_item_id", "quantity"]),
  shipments: Object.freeze([
    "id",
    "order_id",
    "active_for_order_id",
    "courier_name",
    "awb_number",
    "tracking_url",
    "status",
  ]),
  invoices: Object.freeze([
    "id",
    "order_id",
    "active_for_order_id",
    "invoice_number",
    "status",
    "issued_at",
    "data",
    "cancelled_at",
  ]),
  gateway_refunds: Object.freeze(["id", "order_id", "amount", "status"]),
});

/** Rows can only be added, never changed or deleted (immutability triggers). */
export const APPEND_ONLY_TABLES = Object.freeze([
  "audit_logs",
  "cod_remittances",
  "inventory_movements",
  "order_status_history",
  "refunds",
  "shipment_events",
]);

/** Rows are never deleted (no-delete triggers): they are archived or cancelled instead. */
export const NO_DELETE_TABLES = Object.freeze([
  "customers",
  "gateway_refunds",
  "inventory",
  "invoices",
  "orders",
  "payment_links",
  "payments",
  "product_variants",
  "products",
]);

const MIGRATIONS_TABLE = "_prisma_migrations";

const ident = (name) => pg.escapeIdentifier(name);

/** A random password made of URL-safe characters (no quoting needed anywhere). */
export function generatePassword(bytes = 24) {
  return randomBytes(bytes).toString("base64url");
}

/**
 * The SCRAM-SHA-256 verifier PostgreSQL stores for a password (RFC 5802/7677, 4096 iterations, the
 * server default). Sending the verifier instead of the password keeps the password itself out of the
 * server's statement logs.
 */
export function scramVerifier(password) {
  if (!/^[\x21-\x7e]{16,}$/.test(password)) {
    throw new Error("Database passwords must be at least 16 printable ASCII characters without spaces.");
  }
  const salt = randomBytes(16);
  const iterations = 4096;
  const salted = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  const clientKey = createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = createHash("sha256").update(clientKey).digest();
  const serverKey = createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

export async function connect(connectionString) {
  const client = new pg.Client({ connectionString, application_name: "saree-db-roles" });
  await client.connect();
  // Never wait forever behind a running app's transaction.
  await client.query("SET lock_timeout = '15s'");
  return client;
}

/** Runs `work` in one transaction: every change of a step applies, or none does. */
export async function inTransaction(client, work) {
  await client.query("BEGIN");
  try {
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function isSuperuser(client) {
  const { rows } = await client.query("SELECT rolsuper FROM pg_roles WHERE rolname = current_user");
  return rows[0]?.rolsuper === true;
}

export async function existingRoles(client) {
  const { rows } = await client.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1::text[])", [
    Object.values(ROLES),
  ]);
  return new Set(rows.map((row) => row.rolname));
}

/**
 * Creates the login roles, or updates them. `passwords` holds a password per kind ("owner", "app",
 * "backup", "store"); a kind without one keeps its current password (it must exist already). Only the
 * owner may create databases, and only when asked (a local cluster: test databases and Prisma's
 * shadow database). Needs a superuser.
 */
export async function ensureRoles(client, { passwords, ownerCanCreateDatabases = false }) {
  const existing = await existingRoles(client);
  for (const [kind, role] of Object.entries(ROLES)) {
    const password = passwords[kind];
    const createdb = kind === "owner" && ownerCanCreateDatabases ? "CREATEDB" : "NOCREATEDB";
    const passwordClause = password ? ` PASSWORD ${pg.escapeLiteral(scramVerifier(password))}` : "";
    if (existing.has(role)) {
      await client.query(`ALTER ROLE ${ident(role)} WITH LOGIN ${createdb} NOCREATEROLE${passwordClause}`);
    } else {
      if (!password) throw new Error(`A password is needed to create the role ${role}.`);
      await client.query(`CREATE ROLE ${ident(role)} WITH LOGIN ${createdb} NOCREATEROLE${passwordClause}`);
    }
  }
  const { rows } = await client.query(
    `SELECT rolname FROM pg_roles
     WHERE rolname = ANY($1::text[]) AND (rolsuper OR rolbypassrls OR rolreplication OR rolcreaterole)`,
    [Object.values(ROLES)],
  );
  if (rows.length > 0) {
    throw new Error(
      `These roles have administrator rights, which defeats the separation: ${rows.map((row) => row.rolname).join(", ")}. ` +
        "Remove them (ALTER ROLE … NOSUPERUSER NOBYPASSRLS NOREPLICATION NOCREATEROLE) and run this again.",
    );
  }
}

/**
 * Makes saree_owner own the current database and everything in its public schema (tables with their
 * indexes, constraints, triggers and sequences; views; functions; enum types). Needs a superuser.
 */
export async function takeOwnership(client, database) {
  const owner = ROLES.owner;
  await client.query(`ALTER DATABASE ${ident(database)} OWNER TO ${ident(owner)}`);
  const { rows } = await client.query(
    `SELECT format('ALTER TABLE public.%I OWNER TO %I', tablename, $1::text) AS sql
       FROM pg_tables WHERE schemaname = 'public' AND tableowner <> $1
     UNION ALL
     SELECT format('ALTER VIEW public.%I OWNER TO %I', viewname, $1::text)
       FROM pg_views WHERE schemaname = 'public' AND viewowner <> $1
     UNION ALL
     SELECT format('ALTER FUNCTION %s OWNER TO %I', p.oid::regprocedure, $1::text)
       FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) <> $1
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
     UNION ALL
     SELECT format('ALTER TYPE public.%I OWNER TO %I', t.typname, $1::text)
       FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public' AND t.typtype IN ('e', 'd') AND pg_get_userbyid(t.typowner) <> $1
        AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = t.oid AND d.deptype = 'e')`,
    [owner],
  );
  for (const { sql } of rows) await client.query(sql);
  // Sequences that belong to no table (a table's own sequences moved with it above).
  const sequences = await client.query(
    `SELECT format('ALTER SEQUENCE public.%I OWNER TO %I', sequencename, $1::text) AS sql
       FROM pg_sequences WHERE schemaname = 'public' AND sequenceowner <> $1`,
    [owner],
  );
  for (const { sql } of sequences.rows) await client.query(sql);
}

/** The owner of the database's tables (of the migration history table), or null before any migration. */
export async function tableOwner(client) {
  const { rows } = await client.query(
    "SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = $1",
    [MIGRATIONS_TABLE],
  );
  return rows[0]?.tableowner ?? null;
}

/**
 * The rights of saree_app, saree_backup and saree_store in the current database (idempotent). Run as
 * saree_owner or a superuser, in one transaction (a running app sees the old rights or the new ones).
 * Roles that do not exist are skipped.
 */
export async function applyPrivileges(client, database) {
  const roles = await existingRoles(client);
  const { rows } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  const tables = new Set(rows.map((row) => row.tablename));
  const owner = ident(ROLES.owner);
  const db = ident(database);
  const statements = [
    // Nobody connects or creates temporary tables without being named, and nobody but the owner sees
    // the schema (PostgreSQL 15+ already keeps CREATE on it for the owner alone).
    `REVOKE ALL ON DATABASE ${db} FROM PUBLIC`,
    `REVOKE ALL ON SCHEMA public FROM PUBLIC`,
    // Functions run only from their triggers: nobody calls them (one planted through a tampered backup
    // could otherwise be called by any user). Applied after every migration and restore.
    `REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`,
  ];
  for (const role of [ROLES.app, ROLES.backup, ROLES.store].filter((name) => roles.has(name)).map(ident)) {
    statements.push(`GRANT CONNECT ON DATABASE ${db} TO ${role}`, `GRANT USAGE ON SCHEMA public TO ${role}`);
  }
  if (roles.has(ROLES.app)) {
    const app = ident(ROLES.app);
    statements.push(
      // Rows only: no TRUNCATE (it skips row triggers), REFERENCES or TRIGGER.
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${app}`,
      `REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM ${app}`,
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${app}`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${app}`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${app}`,
    );
    if (tables.has(MIGRATIONS_TABLE))
      statements.push(`REVOKE ALL ON TABLE public.${ident(MIGRATIONS_TABLE)} FROM ${app}`);
    for (const table of APPEND_ONLY_TABLES.filter((name) => tables.has(name))) {
      statements.push(`REVOKE UPDATE, DELETE ON TABLE public.${ident(table)} FROM ${app}`);
    }
    for (const table of NO_DELETE_TABLES.filter((name) => tables.has(name))) {
      statements.push(`REVOKE DELETE ON TABLE public.${ident(table)} FROM ${app}`);
    }
  }
  if (roles.has(ROLES.backup)) {
    const backup = ident(ROLES.backup);
    statements.push(
      `GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${backup}`,
      `GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${backup}`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT SELECT ON TABLES TO ${backup}`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${owner} IN SCHEMA public GRANT SELECT ON SEQUENCES TO ${backup}`,
    );
  }
  if (roles.has(ROLES.store)) {
    const store = ident(ROLES.store);
    // From nothing every time, so a right a later version takes away is really gone.
    statements.push(
      `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${store}`,
      `REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${store}`,
    );
    for (const [table, rights] of Object.entries(STORE_TABLE_RIGHTS)) {
      if (tables.has(table)) statements.push(`GRANT ${rights.join(", ")} ON TABLE public.${ident(table)} TO ${store}`);
    }
    // A renamed or dropped column fails here, in the deploy, rather than quietly in the shop.
    for (const [table, columns] of Object.entries(STORE_COLUMN_READS)) {
      if (tables.has(table)) {
        statements.push(`GRANT SELECT (${columns.map(ident).join(", ")}) ON TABLE public.${ident(table)} TO ${store}`);
      }
    }
    for (const [table, rights] of Object.entries(STORE_COLUMN_WRITES)) {
      if (!tables.has(table)) continue;
      for (const [right, columns] of Object.entries(rights)) {
        statements.push(
          `GRANT ${right} (${columns.map(ident).join(", ")}) ON TABLE public.${ident(table)} TO ${store}`,
        );
      }
    }
  }
  for (const sql of statements) await client.query(sql);
}

/** A connection URL with another user and password (host, port, database and parameters kept). */
export function urlWithCredentials(baseUrl, user, password, database) {
  const url = new URL(baseUrl);
  url.username = encodeURIComponent(user);
  url.password = encodeURIComponent(password);
  if (database) url.pathname = `/${encodeURIComponent(database)}`;
  return url.toString();
}

/** The password in a URL when it belongs to `role`, else null. */
export function passwordFromUrl(value, role) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return decodeURIComponent(url.username) === role && url.password ? decodeURIComponent(url.password) : null;
  } catch {
    return null;
  }
}
