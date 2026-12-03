import { PrismaPg } from "@prisma/adapter-pg";
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { POST as customerAuthRoute } from "@/app/api/customer/auth/[...all]/route";
import { resetEnvCache } from "@/config/env";
import { PrismaClient } from "@/generated/prisma/client";
import { checkDatabaseUser, storeStartupRefusal } from "@/lib/database-user-check";
import { db } from "@/lib/db";
import { setEmailTransportForTesting } from "@/lib/email/mailer";
import { logger } from "@/lib/logger";
import { consumeDbRateLimit, peekDbRateLimit, refundDbRateLimit, resetDbRateLimit } from "@/lib/rate-limit";
import { publicProductsQuerySchema } from "@/modules/catalog/catalog.schemas";
import {
  checkDelivery,
  getPublicFilters,
  getPublicProduct,
  getPublicShop,
  listPublicCategories,
  listPublicProducts,
  quoteCart,
} from "@/modules/catalog/catalog.service";
import {
  addMyAddress,
  getMyProfile,
  listMyAddresses,
  updateMyProfile,
} from "@/modules/customer-accounts/customer-accounts.service";
import { getCurrentCustomer } from "@/modules/customer-accounts/customer-session";
import sharp from "sharp";

import { issueDueWebsiteInvoices } from "@/modules/checkout/auto-invoices.service";
import { getMyOrder, myInvoicePdf, startMyPayment } from "@/modules/checkout/customer-orders.service";
import { deleteMyAccount } from "@/modules/customer-accounts/customer-accounts.service";
import { markPhoneChecked, transitionOrder } from "@/modules/orders/orders.service";
import { myReturnPhoto, requestMyReturn } from "@/modules/return-requests/customer-return-requests.service";
import { declineReturnRequest } from "@/modules/return-requests/return-requests.service";
import {
  fileOrderRequest,
  processDueOrderRequests,
  waitForOrderRequest,
} from "@/modules/checkout/order-requests.service";
import { addCustomerAddress } from "@/modules/customers/customers.service";
import { CHECKOUT_VERIFIED_EVENT } from "@/modules/razorpay/razorpay.rules";
import { processDueWebhookEvents, storeWebhookEvent } from "@/modules/webhooks/webhook-events.service";

import {
  APPEND_ONLY_TABLES,
  NO_DELETE_TABLES,
  ROLES,
  STORE_COLUMN_READS,
  STORE_TABLE_RIGHTS,
} from "../../scripts/db/roles.mjs";
import { queryAsOwner } from "../helpers/db";
import { adminContext, idempotency } from "../helpers/context";
import { ensureSettings, makeCategory, makeCustomer, makeProduct, sampleAddress } from "../helpers/factories";
import { startFakeRazorpay } from "../helpers/fake-razorpay";
import { statusChange } from "../helpers/orders-helpers";

const RAZORPAY_KEYS = { keyId: "rzp_test_StoreUserKey12345", keySecret: "store-user-key-secret" };

/**
 * The database users (docs/operations.md#database-users): the whole integration suite runs its code as
 * the app user, which proves the app works with these rights; this file checks what that user may not
 * do. A raw client on the same URL shows the exact SQLSTATE (42501 = insufficient privilege).
 */

let app: pg.Client;

beforeAll(async () => {
  app = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await app.connect();
});

afterAll(async () => {
  await app.end();
});

async function sqlState(client: pg.Client, sql: string): Promise<string | null> {
  try {
    await client.query(sql);
    return null;
  } catch (error) {
    return (error as { code?: string }).code ?? "unknown";
  }
}

const refused = (sql: string) => sqlState(app, sql);

describe("the app's database user", () => {
  it("owns nothing and has no administrator rights", async () => {
    const { rows } = await app.query<{ user: string; owns_tables: boolean; superuser: boolean; createdb: boolean }>(
      `SELECT current_user AS "user",
              EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user) AS owns_tables,
              r.rolsuper AS superuser, r.rolcreatedb AS createdb
         FROM pg_roles r WHERE r.rolname = current_user`,
    );
    expect(rows[0]).toEqual({ user: ROLES.app, owns_tables: false, superuser: false, createdb: false });
    const { rows: tables } = await queryAsOwner<{ owner: string }>(
      "SELECT DISTINCT tableowner AS owner FROM pg_tables WHERE schemaname = 'public'",
    );
    expect(tables).toEqual([{ owner: ROLES.owner }]);
  });

  it("cannot change tables, switch the protections off or empty tables", async () => {
    expect(await refused("ALTER TABLE audit_logs DISABLE TRIGGER ALL")).toBe("42501");
    expect(await refused("DROP TRIGGER audit_logs_immutable ON audit_logs")).toBe("42501");
    expect(await refused("ALTER TABLE orders ADD COLUMN intruder integer")).toBe("42501");
    expect(await refused("DROP TABLE refunds")).toBe("42501");
    expect(await refused("TRUNCATE audit_logs")).toBe("42501");
    // Replica mode would skip every trigger: only superusers may switch it on.
    expect(await refused("SET session_replication_role = replica")).toBe("42501");
    expect(await refused("CREATE TABLE intruder (id integer)")).toBe("42501");
    expect(await refused("CREATE FUNCTION intruder() RETURNS integer LANGUAGE sql AS 'SELECT 1'")).toBe("42501");
    expect(await refused("CREATE TEMPORARY TABLE intruder (id integer)")).toBe("42501");
    expect(await refused("SELECT count(*) FROM _prisma_migrations")).toBe("42501");
  });

  it("cannot change or delete history rows, or delete orders, products, customers, payments and invoices", async () => {
    // Rights are checked before any row is read, so WHERE false is enough.
    for (const table of APPEND_ONLY_TABLES) {
      expect(await refused(`UPDATE ${table} SET id = id WHERE false`), table).toBe("42501");
      expect(await refused(`DELETE FROM ${table} WHERE false`), table).toBe("42501");
      expect(await refused(`SELECT 1 FROM ${table} WHERE false FOR UPDATE`), table).toBe("42501");
    }
    for (const table of NO_DELETE_TABLES) {
      expect(await refused(`DELETE FROM ${table} WHERE false`), table).toBe("42501");
    }
  });

  it("still reads, adds and changes the rows the app works with", async () => {
    await db.auditLog.create({ data: { action: "settings.updated", entityType: "settings", summary: "check" } });
    expect(await refused("SELECT count(*) FROM audit_logs")).toBeNull();
    expect(await refused("UPDATE orders SET internal_notes = internal_notes WHERE false")).toBeNull();
    expect(await refused("DELETE FROM customer_addresses WHERE false")).toBeNull();
    expect(await refused("DELETE FROM rate_limit_buckets WHERE false")).toBeNull();
    expect(await refused("SELECT 1 FROM orders WHERE false FOR UPDATE")).toBeNull();
  });

  it("leaves the triggers in force for the owner too", async () => {
    await db.auditLog.create({ data: { action: "settings.updated", entityType: "settings", summary: "check" } });
    const error = await queryAsOwner("DELETE FROM audit_logs").catch((caught: unknown) => caught);
    expect((error as { code?: string }).code).toBe("55000");
  });

  it("gets the same rights on tables that later migrations create", async () => {
    await queryAsOwner("CREATE TABLE zz_future_table (id integer PRIMARY KEY)");
    try {
      expect(await refused("INSERT INTO zz_future_table VALUES (1)")).toBeNull();
      expect(await refused("UPDATE zz_future_table SET id = 2")).toBeNull();
      expect(await refused("TRUNCATE zz_future_table")).toBe("42501");
      expect(await refused("ALTER TABLE zz_future_table ADD COLUMN intruder integer")).toBe("42501");
    } finally {
      await queryAsOwner("DROP TABLE zz_future_table");
    }
  });
});

describe.runIf(Boolean(process.env.TEST_STORE_DATABASE_URL))("the shop app's database user", () => {
  let store: pg.Client;

  beforeAll(async () => {
    store = new pg.Client({ connectionString: process.env.TEST_STORE_DATABASE_URL });
    await store.connect();
  });

  afterAll(async () => {
    await store.end();
  });

  it("owns nothing and has no administrator rights", async () => {
    const { rows } = await store.query<{ user: string; superuser: boolean; createdb: boolean; createrole: boolean }>(
      `SELECT current_user AS "user", rolsuper AS superuser, rolcreatedb AS createdb, rolcreaterole AS createrole
         FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows[0]).toEqual({ user: ROLES.store, superuser: false, createdb: false, createrole: false });
  });

  /** Runs the app's own code with the shop app's database user in place of the admin app's. */
  async function asStoreUser<T>(work: () => Promise<T>): Promise<T> {
    const holder = globalThis as unknown as { __prisma?: PrismaClient };
    const appClient = holder.__prisma;
    const storeClient = new PrismaClient({
      adapter: new PrismaPg({ connectionString: process.env.TEST_STORE_DATABASE_URL!, options: "-c TimeZone=UTC" }),
    });
    holder.__prisma = storeClient;
    try {
      return await work();
    } finally {
      holder.__prisma = appClient;
      await storeClient.$disconnect();
    }
  }

  it("stores webhooks and counts rate limits with the app's own code", async () => {
    // The admin's own sign-in counter, in the same table.
    await consumeDbRateLimit("login:account", 20, 900);
    await asStoreUser(async () => {
      const event = { provider: "DELHIVERY" as const, eventId: "store-user-check", eventType: "tracking", payload: {} };
      expect(await storeWebhookEvent(event)).toEqual({ duplicate: false });
      expect(await storeWebhookEvent(event)).toEqual({ duplicate: true });
      expect((await consumeDbRateLimit("webhook:store-user-check", 5, 60)).count).toBe(1);
      await refundDbRateLimit("webhook:store-user-check", 60);
      expect((await peekDbRateLimit("webhook:store-user-check", 5, 60)).count).toBe(0);
      await resetDbRateLimit("webhook:store-user-check");
      // The admin's counters are out of its sight and reach: it cannot read, reset or fill them up.
      expect((await peekDbRateLimit("login:account", 20, 900)).count).toBe(0);
      await resetDbRateLimit("login:account");
      await expect(consumeDbRateLimit("login:account", 20, 900)).rejects.toThrow(/row-level security/);
      // Webhooks it stores start new and untried.
      await expect(
        db.webhookEvent.createMany({
          data: [{ provider: "RAZORPAY", eventId: "planted", eventType: "payment.captured", attempts: 9 }],
        }),
      ).rejects.toThrow(/only store new webhook events/);
      // Nothing else: not even the webhooks it stored.
      await expect(db.webhookEvent.count()).rejects.toThrow(/denied/i);
      await expect(db.payment.count()).rejects.toThrow(/denied/i);
      await expect(db.admin.findFirst()).rejects.toThrow(/denied/i);
    });
    expect(await db.webhookEvent.count({ where: { eventId: "store-user-check", status: "PENDING" } })).toBe(1);
    expect((await peekDbRateLimit("login:account", 20, 900)).count).toBe(1);
  });

  it("links an account only to the customer with its own verified email, and changes only linked customers", async () => {
    const own = await makeCustomer({ name: "Asha", email: "asha-link@example.test" });
    const other = await makeCustomer({ name: "WhatsApp only", email: "someone-else@example.test" });
    const account = await db.customerUser.create({
      data: { email: "asha-link@example.test", emailVerified: true, name: "Asha" },
    });
    await asStoreUser(async () => {
      const update = (customerId: string) =>
        db.customerUser.update({ where: { id: account.id }, data: { customerId }, select: { id: true } });
      await expect(update(other.id)).rejects.toThrow(/only to the customer with its own verified email/);
      await expect(
        db.customer.update({ where: { id: other.id }, data: { name: "Taken over" }, select: { id: true } }),
      ).rejects.toThrow(/only customers with a website account/);
      await update(own.id);
      await expect(update(other.id)).rejects.toThrow(/stays linked to its customer/);
      await db.customer.update({ where: { id: own.id }, data: { name: "Asha Rao" }, select: { id: true } });
      await expect(
        db.customerUser.create({
          data: { email: "new-link@example.test", emailVerified: true, name: "New", customerId: other.id },
          select: { id: true },
        }),
      ).rejects.toThrow(/starts unlinked/);
    });
    expect((await db.customer.findUniqueOrThrow({ where: { id: other.id } })).name).toBe("WhatsApp only");
    expect((await db.customer.findUniqueOrThrow({ where: { id: own.id } })).name).toBe("Asha Rao");
  });

  it("signs customers in and keeps their profile and addresses with the app's own code", async () => {
    await ensureSettings({ shopName: "Silk Corner" });
    const sent: string[] = [];
    setEmailTransportForTesting({
      send: async (email) => {
        sent.push(email.subject);
        return { messageId: "<store-user@example.test>" };
      },
      describe: () => ({ from: "Shop <shop@example.test>", host: "smtp.example.test" }),
    });
    const email = "store-user@example.test";
    const post = (path: string, body: unknown, cookie?: string) =>
      customerAuthRoute(
        new NextRequest(new URL(`/api/customer/auth${path}`, "http://localhost:3000"), {
          method: "POST",
          headers: {
            origin: "http://localhost:3000",
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.250",
            ...(cookie ? { cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
      );
    try {
      await asStoreUser(async () => {
        expect((await post("/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
        // The shop app cannot read the outbox: the code is looked up as the table owner.
        const { rows } = await queryAsOwner<{ code: string }>(
          "SELECT payload->>'code' AS code FROM email_messages WHERE type = 'CUSTOMER_CODE' ORDER BY created_at DESC LIMIT 1",
        );
        const signedIn = await post("/sign-in/email-otp", { email, otp: rows[0]!.code });
        expect(signedIn.status).toBe(200);
        const cookie = signedIn.headers
          .getSetCookie()
          .find((value) => value.startsWith("saree-customer.session_token="))!
          .split(";")[0]!;
        const headers = new Headers({ cookie });
        const ctx = { adminId: null, requestId: "store-user-check" };

        const first = (await getCurrentCustomer(headers))!;
        expect(first.customerId).toBeNull();
        expect(
          (await updateMyProfile(first, { name: "Store User", phone: "+919876543214" }, ctx)).profileComplete,
        ).toBe(true);
        const linked = (await getCurrentCustomer(headers))!;
        await addMyAddress(linked, { ...sampleAddress, isDefault: true }, { ...ctx, customerId: linked.customerId });
        expect(await listMyAddresses(linked)).toHaveLength(1);
        expect((await getMyProfile(linked)).phone).toBe("+919876543214");
      });
    } finally {
      setEmailTransportForTesting(null);
    }
    const customer = await db.customer.findFirstOrThrow({ where: { email }, select: { id: true, notes: true } });
    expect(customer.notes).toBeNull();
    expect(await db.auditLog.count({ where: { customerId: customer.id } })).toBeGreaterThanOrEqual(3);
  });

  it("files website orders and reads them back with the app's own code, while the admin app places them", async () => {
    await ensureSettings({ shopName: "Silk Corner", codEnabled: true });
    const fake = await startFakeRazorpay(RAZORPAY_KEYS);
    Object.assign(process.env, {
      APP_SURFACE: "store",
      RAZORPAY_KEY_ID: RAZORPAY_KEYS.keyId,
      RAZORPAY_KEY_SECRET: RAZORPAY_KEYS.keySecret,
      RAZORPAY_API_URL: fake.url,
    });
    resetEnvCache();
    try {
      const { variant } = await makeProduct({ stock: 4, sellingPrice: 150_000, mrp: 200_000, costPrice: 60_000 });
      const customer = await makeCustomer({ email: "store-checkout@example.test" });
      const account = await db.customerUser.create({
        data: {
          email: "store-checkout@example.test",
          emailVerified: true,
          name: customer.name,
          customerId: customer.id,
        },
      });
      const address = await addCustomerAddress(
        customer.id,
        { ...sampleAddress, isDefault: true },
        await adminContext(),
      );
      const principal = {
        userId: account.id,
        customerId: customer.id,
        email: account.email,
        emailVerified: true,
        name: customer.name,
      };
      const file = (key: string, paymentMode: "COD" | "PREPAID") =>
        asStoreUser(() =>
          fileOrderRequest({
            kind: "PLACE",
            accountId: account.id,
            customerId: customer.id,
            idempotencyKey: key,
            requestHash: key.padEnd(64, "0").slice(0, 64),
            payload: { items: [{ variantId: variant.id, quantity: 1 }], addressId: address.id, paymentMode },
          }),
        );

      // Cash on delivery: filed by the shop app, placed by the admin app, read back by the shop app.
      const cod = await file("store-user-cod", "COD");
      expect(await processDueOrderRequests()).toMatchObject({ done: 1, rejected: 0 });
      const codOrder = await asStoreUser(async () => {
        const answer = await waitForOrderRequest(cod.id);
        expect(answer.status).toBe("DONE");
        await expect(db.order.findFirst({ select: { totalCost: true } })).rejects.toThrow(/denied/i);
        await expect(db.orderItem.findFirst({ select: { unitCost: true } })).rejects.toThrow(/denied/i);
        // Finished: it can no longer be given up.
        await expect(
          db.orderRequest.updateMany({ where: { id: cod.id }, data: { status: "ABANDONED", processedAt: new Date() } }),
        ).rejects.toThrow(/finished order request/);
        return getMyOrder(principal, answer.orderId!);
      });
      expect(codOrder).toMatchObject({ status: "CONFIRMED", paymentMode: "COD" });

      // Online: the admin app makes the Razorpay order; the shop app hands it to Checkout and stores what
      // the browser reported for the admin app's worker, which checks the signature and confirms the order.
      const online = await file("store-user-online", "PREPAID");
      expect(await processDueOrderRequests()).toMatchObject({ done: 1 });
      const payment = await asStoreUser(async () => {
        const answer = await waitForOrderRequest(online.id);
        return startMyPayment(principal, answer.orderId!);
      });
      expect(payment).toMatchObject({ keyId: RAZORPAY_KEYS.keyId, name: "Silk Corner", amount: 150_000 });
      const paid = fake.payOrder(payment.razorpayOrderId);
      await asStoreUser(() =>
        storeWebhookEvent({
          provider: "RAZORPAY",
          eventId: `checkout-${paid.payment.id}-${paid.signature.slice(0, 16)}`,
          eventType: CHECKOUT_VERIFIED_EVENT,
          payload: { orderId: payment.razorpayOrderId, paymentId: paid.payment.id, signature: paid.signature },
        }),
      );
      await processDueWebhookEvents();
      const onlineOrderId = (await db.orderRequest.findUniqueOrThrow({ where: { id: online.id } })).orderId!;
      const confirmed = await asStoreUser(() => getMyOrder(principal, onlineOrderId));
      expect(confirmed).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
    } finally {
      process.env.APP_SURFACE = "all";
      for (const key of ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"]) process.env[key] = "";
      delete process.env.RAZORPAY_API_URL;
      resetEnvCache();
      await fake.close();
    }
  });

  it("runs My orders with the app's own code: view, cancel, ask for a return, download the invoice, delete the account", async () => {
    await ensureSettings({ shopName: "Silk Corner", codEnabled: true });
    await db.businessSettings.update({ where: { id: 1 }, data: { autoInvoices: true } });
    await adminContext();
    process.env.APP_SURFACE = "store";
    resetEnvCache();
    try {
      const { variant } = await makeProduct({ stock: 5, sellingPrice: 150_000, mrp: 200_000, costPrice: 60_000 });
      const customer = await makeCustomer({ email: "store-mine@example.test" });
      const account = await db.customerUser.create({
        data: { email: "store-mine@example.test", emailVerified: true, name: customer.name, customerId: customer.id },
      });
      const address = await addCustomerAddress(
        customer.id,
        { ...sampleAddress, isDefault: true },
        await adminContext(),
      );
      const principal = {
        userId: account.id,
        customerId: customer.id,
        email: account.email,
        emailVerified: true,
        name: customer.name,
        signedInAt: new Date().toISOString(),
      };
      const placeCod = async (key: string) => {
        const filed = await asStoreUser(() =>
          fileOrderRequest({
            kind: "PLACE",
            accountId: account.id,
            customerId: customer.id,
            idempotencyKey: key,
            requestHash: key.padEnd(64, "0").slice(0, 64),
            payload: { items: [{ variantId: variant.id, quantity: 1 }], addressId: address.id, paymentMode: "COD" },
          }),
        );
        await processDueOrderRequests();
        return (await db.orderRequest.findUniqueOrThrow({ where: { id: filed.id } })).orderId!;
      };

      // Cancel: filed by the shop app, carried out by the admin app.
      const first = await placeCod("store-mine-1");
      expect((await asStoreUser(() => getMyOrder(principal, first))).actions.canCancel).toBe(true);
      await asStoreUser(() =>
        fileOrderRequest({
          kind: "CANCEL",
          accountId: account.id,
          customerId: customer.id,
          idempotencyKey: `cancel-${first}`,
          requestHash: "c".repeat(64),
          payload: { orderId: first },
          orderId: first,
        }),
      );
      await processDueOrderRequests();
      expect((await asStoreUser(() => getMyOrder(principal, first))).status).toBe("CANCELLED");

      // A delivered order: a return request with a photo, the invoice download.
      const second = await placeCod("store-mine-2");
      const ctx = await adminContext();
      await markPhoneChecked(second, ctx);
      await transitionOrder(second, statusChange("DELIVERED"), ctx, { idempotency: idempotency("orders.status") });
      await issueDueWebsiteInvoices();
      const png = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#b02040" } })
        .png()
        .toBuffer();
      const request = await asStoreUser(async () => {
        const seen = await getMyOrder(principal, second);
        expect(seen.invoice).not.toBeNull();
        const pdf = await myInvoicePdf(principal, second);
        expect(Buffer.from(pdf.bytes).subarray(0, 5).toString()).toBe("%PDF-");
        const asked = await requestMyReturn(
          principal,
          second,
          { reason: "DAMAGED", details: "Torn", items: [{ orderItemId: seen.items[0]!.id, quantity: 1 }] },
          [new File([new Uint8Array(png)], "torn.png", { type: "image/png" })],
        );
        expect((await myReturnPhoto(principal, second, asked.id, asked.photoIds[0]!)).contentType).toBe("image/webp");
        // Only the admin app decides.
        await expect(db.returnRequest.updateMany({ data: { status: "APPROVED" } })).rejects.toThrow(/denied/i);
        return asked;
      });
      await declineReturnRequest(request.id, { reason: "Not within the rules" }, ctx);

      // Delete the account: the admin's notes go too, though the shop app can neither read nor write them.
      await db.customer.update({ where: { id: customer.id }, data: { notes: "Prefers calls after 6 pm" } });
      const stranger = await makeCustomer({ name: "No website account" });
      await asStoreUser(async () => {
        await expect(
          db.customer.update({ where: { id: customer.id }, data: { notes: null }, select: { id: true } }),
        ).rejects.toThrow(/denied/i);
        await expect(
          db.customer.update({
            where: { id: stranger.id },
            data: { accountDeletedAt: new Date() },
            select: { id: true },
          }),
        ).rejects.toThrow(/only mark a website customer/);
        await deleteMyAccount(principal, { adminId: null, customerId: customer.id, requestId: "store-user" });
      });
      const anonymised = await db.customer.findUniqueOrThrow({ where: { id: customer.id } });
      expect(anonymised).toMatchObject({ name: "Deleted customer", email: null, notes: null });
      expect(anonymised.accountDeletedAt).toBeInstanceOf(Date);
      expect(await db.customerUser.count({ where: { id: account.id } })).toBe(0);
      expect(await db.returnRequestPhoto.count()).toBe(0);
      // The mark never changes; notes the owner writes afterwards stay.
      await expect(
        db.customer.update({ where: { id: customer.id }, data: { accountDeletedAt: null } }),
      ).rejects.toThrow(/cannot change/);
      await db.customer.update({ where: { id: customer.id }, data: { notes: "Refund sent by UPI" } });
      expect((await db.customer.findUniqueOrThrow({ where: { id: customer.id } })).notes).toBe("Refund sent by UPI");
    } finally {
      process.env.APP_SURFACE = "all";
      resetEnvCache();
    }
  });

  it("reads the public catalog with the app's own code", async () => {
    await ensureSettings({ shopName: "Silk Corner" });
    const category = await makeCategory({ name: "Silk Sarees" });
    const made = await makeProduct({ name: "Store user saree", categoryId: category.id, stock: 4 });
    await db.product.update({ where: { id: made.product.id }, data: { slug: "store-user-saree", fabric: "Silk" } });
    await db.productImage.create({
      data: {
        productId: made.product.id,
        storageKey: "products/2026/11/store-user.webp",
        thumbnailKey: "products/2026/11/store-user-thumb.webp",
        altText: "Saree",
        width: 1200,
        height: 1600,
        sizeBytes: 1000,
        mimeType: "image/webp",
      },
    });
    await asStoreUser(async () => {
      expect((await getPublicShop()).name).toBe("Silk Corner");
      expect((await listPublicCategories()).map((entry) => [entry.slug, entry.productCount])).toEqual([
        ["silk-sarees", 1],
      ]);
      const listed = await listPublicProducts(publicProductsQuerySchema.parse({ fabric: "silk", inStock: "true" }));
      expect(listed.data.map((card) => [card.slug, card.stockStatus, card.image?.altText])).toEqual([
        ["store-user-saree", "IN_STOCK", "Saree"],
      ]);
      expect((await getPublicProduct("store-user-saree")).variants).toHaveLength(1);
      expect((await getPublicFilters({})).fabrics).toEqual([{ value: "Silk", count: 1 }]);
      expect((await checkDelivery("560001")).deliverable).toBe(true);
      const quote = await quoteCart({ items: [{ variantId: made.variant.id, quantity: 1 }], paymentMode: "PREPAID" });
      expect(quote.canCheckout).toBe(true);
    });
  });

  it("cannot read, change or create anything else", async () => {
    const { rows } = await queryAsOwner<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename",
    );
    const closed = rows
      .map((row) => row.tablename)
      .filter((table) => !(table in STORE_TABLE_RIGHTS) && !(table in STORE_COLUMN_READS));
    expect(closed).toEqual(
      expect.arrayContaining(["admins", "payments", "audit_logs", "email_messages", "_prisma_migrations"]),
    );
    for (const table of closed) {
      expect(await sqlState(store, `SELECT 1 FROM ${table} WHERE false`), table).toBe("42501");
      expect(await sqlState(store, `DELETE FROM ${table} WHERE false`), table).toBe("42501");
    }
    // Listed columns can be read; ids never change, rows are never deleted, and no other column is readable.
    for (const [table, columns] of Object.entries(STORE_COLUMN_READS)) {
      expect(await sqlState(store, `SELECT ${columns.join(", ")} FROM ${table} WHERE false`), table).toBeNull();
      expect(await sqlState(store, `UPDATE ${table} SET id = id WHERE false`), table).toBe("42501");
      expect(await sqlState(store, `DELETE FROM ${table} WHERE false`), table).toBe("42501");
      // Every one of these tables has a column the shop app may not read, so "all columns" is refused.
      expect(await sqlState(store, `SELECT * FROM ${table} WHERE false`), `${table} *`).toBe("42501");
    }
    // Customers: name, phone and email only, never the admin's notes. Audit entries and queued emails can
    // be added, never read.
    expect(
      await sqlState(store, "UPDATE customers SET name = name, phone = phone, email = email WHERE false"),
    ).toBeNull();
    expect(await sqlState(store, "UPDATE customers SET notes = notes WHERE false")).toBe("42501");
    expect(await sqlState(store, "SELECT notes FROM customers WHERE false")).toBe("42501");
    expect(
      await sqlState(store, "INSERT INTO customers (name, phone, notes) SELECT 'x', '+919000000000', 'x' WHERE false"),
    ).toBe("42501");
    expect(await sqlState(store, "SELECT summary FROM audit_logs WHERE false")).toBe("42501");
    expect(await sqlState(store, "SELECT payload FROM email_messages WHERE false")).toBe("42501");
    expect(await sqlState(store, "UPDATE email_messages SET status = status WHERE false")).toBe("42501");
    // Orders: the customer's own view only, never the cost, internal notes or phone check; and the shop app
    // never writes an order itself (the admin app places them from its order requests).
    expect(await sqlState(store, "SELECT total_cost FROM orders WHERE false")).toBe("42501");
    expect(await sqlState(store, "SELECT internal_notes FROM orders WHERE false")).toBe("42501");
    expect(await sqlState(store, "SELECT phone_checked_by FROM orders WHERE false")).toBe("42501");
    expect(await sqlState(store, "SELECT unit_cost, sku FROM order_items WHERE false")).toBe("42501");
    expect(await sqlState(store, "UPDATE orders SET status = status WHERE false")).toBe("42501");
    expect(await sqlState(store, "INSERT INTO orders (order_number) SELECT 'x' WHERE false")).toBe("42501");
    expect(await sqlState(store, "UPDATE order_requests SET status = status WHERE false")).toBeNull();
    expect(await sqlState(store, "UPDATE order_requests SET result = result, order_id = order_id WHERE false")).toBe(
      "42501",
    );
    expect(await sqlState(store, "SELECT payload FROM order_requests WHERE false")).toBe("42501");
    // The database's guards: sign-in codes only in the outbox, and only customers' own changes in the log.
    const rolledBack = async (sql: string) => {
      await store.query("BEGIN");
      try {
        return await sqlState(store, sql);
      } finally {
        await store.query("ROLLBACK");
      }
    };
    const email = (type: string) =>
      `INSERT INTO email_messages (id, type, to_email, payload, dedupe_key, updated_at)
       VALUES (gen_random_uuid(), '${type}', 'anyone@example.test', '{}', 'guard-${type}', now())`;
    expect(await rolledBack(email("SECURITY_ALERT"))).toBe("42501");
    expect(await rolledBack(email("TEST"))).toBe("42501");
    expect(await rolledBack(email("CUSTOMER_CODE"))).toBeNull();
    const customer = await makeCustomer();
    const audit = (adminId: string, customerId: string) =>
      `INSERT INTO audit_logs (id, admin_id, customer_id, action, entity_type, summary)
       VALUES (gen_random_uuid(), ${adminId}, ${customerId}, 'customer.updated', 'customer', 'guard')`;
    const admin = await adminContext();
    expect(await rolledBack(audit(`'${admin.adminId}'`, "NULL"))).toBe("42501");
    expect(await rolledBack(audit("NULL", "NULL"))).toBe("42501");
    expect(await rolledBack(audit("NULL", `'${customer.id}'`))).toBeNull();
    for (const [table, column] of [
      ["products", "cost_price"],
      ["products", "product_code"],
      ["products", "sku"],
      ["products", "tags"],
      ["products", "hsn_code"],
      ["product_variants", "cost_price"],
      ["product_variants", "sku"],
      ["inventory", "physical_quantity"],
      ["inventory", "reserved_quantity"],
      ["inventory", "damaged_quantity"],
      ["business_settings", "business_address"],
      ["business_settings", "email_notifications"],
      ["business_settings", "invoice_prefix"],
    ] as const) {
      expect(await sqlState(store, `SELECT ${column} FROM ${table} WHERE false`), `${table}.${column}`).toBe("42501");
    }
    expect(await sqlState(store, "SELECT 1 FROM webhook_events WHERE false")).toBe("42501");
    expect(await sqlState(store, "UPDATE webhook_events SET attempts = 0 WHERE false")).toBe("42501");
    expect(await sqlState(store, "DELETE FROM webhook_events WHERE false")).toBe("42501");
    expect(await sqlState(store, "TRUNCATE rate_limit_buckets")).toBe("42501");
    expect(await sqlState(store, "CREATE TABLE intruder (id integer)")).toBe("42501");
    expect(await sqlState(store, "CREATE TEMPORARY TABLE intruder (id integer)")).toBe("42501");
    // It may still wake the admin app.
    expect(await sqlState(store, "SELECT pg_notify('nam_fas_work', 'webhook')")).toBeNull();
  });

  it("gets nothing on tables that later migrations create", async () => {
    await queryAsOwner("CREATE TABLE zz_future_store_table (id integer PRIMARY KEY)");
    try {
      expect(await sqlState(store, "SELECT 1 FROM zz_future_store_table")).toBe("42501");
      expect(await sqlState(store, "INSERT INTO zz_future_store_table VALUES (1)")).toBe("42501");
    } finally {
      await queryAsOwner("DROP TABLE zz_future_store_table");
    }
  });
});

describe("the startup check of the database user", () => {
  it("warns when the shop app runs as a user that can read the admin's account, and stops it in production", async () => {
    const warn = vi.spyOn(logger, "warn");
    process.env.APP_SURFACE = "store";
    resetEnvCache();
    try {
      const problems = await checkDatabaseUser();
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("saree_store"),
        expect.objectContaining({ user: ROLES.app }),
      );
      expect(problems).toEqual(
        expect.arrayContaining([expect.stringContaining("the shop app must connect as saree_store")]),
      );
      // instrumentation.ts throws this in production: the shop app does not start.
      expect(storeStartupRefusal(problems)?.message).toMatch(/^The shop app will not start: .*saree_store/);
    } finally {
      process.env.APP_SURFACE = "all";
      resetEnvCache();
      warn.mockRestore();
    }
  });

  it("stays quiet for the admin app's own user", async () => {
    const warn = vi.spyOn(logger, "warn");
    try {
      expect(await checkDatabaseUser()).toEqual([]);
      expect(storeStartupRefusal([])).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe.runIf(Boolean(process.env.TEST_BACKUP_DATABASE_URL))("the backup user", () => {
  it("reads every table, including the migration history, and changes nothing", async () => {
    const backup = new pg.Client({ connectionString: process.env.TEST_BACKUP_DATABASE_URL });
    await backup.connect();
    try {
      for (const table of ["orders", "customers", "audit_logs", "_prisma_migrations"]) {
        expect(await sqlState(backup, `SELECT count(*) FROM ${table}`), table).toBeNull();
      }
      expect(await sqlState(backup, "UPDATE orders SET internal_notes = internal_notes WHERE false")).toBe("42501");
      expect(await sqlState(backup, "DELETE FROM customer_addresses WHERE false")).toBe("42501");
      expect(await sqlState(backup, "INSERT INTO audit_logs (id) VALUES (NULL)")).toBe("42501");
      expect(await sqlState(backup, "CREATE TABLE intruder (id integer)")).toBe("42501");
    } finally {
      await backup.end();
    }
  });
});
