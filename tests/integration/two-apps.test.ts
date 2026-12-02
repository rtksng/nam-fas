import type { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as authRoute } from "@/app/api/auth/[...nextauth]/route";
import { GET as listCategoriesRoute } from "@/app/api/v1/categories/route";
import { POST as courierWebhookRoute } from "@/app/api/webhooks/courier/[provider]/route";
import { POST as razorpayWebhookRoute } from "@/app/api/webhooks/razorpay/route";
import { resetEnvCache } from "@/config/env";
import { db, withTransaction } from "@/lib/db";
import { type EmailTransport, setEmailTransportForTesting } from "@/lib/email/mailer";
import {
  onWorkSignal,
  signalWork,
  startWorkSignalListener,
  stopWorkSignalListener,
  type WorkKind,
} from "@/lib/work-signal";
import { requestEmailDispatch } from "@/modules/notifications/notifications.dispatcher";
import { queueSecurityAlert } from "@/modules/security-alerts/security-alerts.service";
import { DELHIVERY_WEBHOOK_HEADER } from "@/modules/shipping/providers/delhivery";
import { requestWebhookProcessing, storeWebhookEvent } from "@/modules/webhooks/webhook-events.service";

import { createTestAdmin } from "../helpers/context";

/**
 * The shop app and the admin app (docs/storefront-plan.md §2): one build, two doors. The shop app
 * refuses the admin API, the admin app refuses the webhooks, and the shop app wakes the admin app's
 * workers through PostgreSQL (NOTIFY/LISTEN) whenever it saves work for them.
 */

const session = vi.hoisted(() => ({ admin: null as { id: string; name: string; email: string } | null }));

// Auth.js itself is not loaded here: the sign-in route's own door is what is checked.
vi.mock("@/lib/auth", () => ({
  handlers: {
    GET: async () => new Response("{}", { status: 200 }),
    POST: async () => new Response("{}", { status: 200 }),
  },
}));

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: async () => session.admin,
  requireAdminPage: async () => {
    throw new Error("requireAdminPage is not used by API routes");
  },
}));

const ORIGIN = "http://localhost:3000";

function request(method: string, path: string, body?: string): NextRequest {
  const url = new URL(path, ORIGIN);
  const init: RequestInit = { method, headers: { origin: ORIGIN, "content-type": "application/json" } };
  if (body !== undefined) init.body = body;
  return Object.assign(new Request(url, init), { nextUrl: url }) as unknown as NextRequest;
}

const routeContext = (params: Record<string, string> = {}) => ({ params: Promise.resolve(params) });

function runAs(surface: "all" | "admin" | "store"): void {
  process.env.APP_SURFACE = surface;
  resetEnvCache();
}

afterEach(() => {
  runAs("all");
});

describe("the doors in the route handlers", () => {
  beforeEach(async () => {
    const admin = await createTestAdmin();
    session.admin = { id: admin.id, name: admin.name, email: admin.email };
  });

  it("the shop app answers 404 for the admin API, even for a signed-in admin", async () => {
    runAs("store");
    const response = await listCategoriesRoute(request("GET", "/api/v1/categories"), routeContext());
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("NOT_FOUND");

    runAs("admin");
    expect((await listCategoriesRoute(request("GET", "/api/v1/categories"), routeContext())).status).toBe(200);
  });

  it("the admin app wants Cloudflare Access's token for its API and its sign-in, once Access is set up", async () => {
    runAs("admin");
    process.env.CF_ACCESS_TEAM_DOMAIN = "https://saree-shop.cloudflareaccess.com";
    process.env.CF_ACCESS_AUD = "a".repeat(64);
    resetEnvCache();
    try {
      const api = await listCategoriesRoute(request("GET", "/api/v1/categories"), routeContext());
      expect(api.status).toBe(403);
      expect(((await api.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");
      expect((await authRoute(request("GET", "/api/auth/session"))).status).toBe(403);
    } finally {
      delete process.env.CF_ACCESS_TEAM_DOMAIN;
      delete process.env.CF_ACCESS_AUD;
      resetEnvCache();
    }
    expect((await listCategoriesRoute(request("GET", "/api/v1/categories"), routeContext())).status).toBe(200);
    expect((await authRoute(request("GET", "/api/auth/session"))).status).toBe(200);
  });

  it("the shop app takes the courier's webhook with the webhook secret alone, without its API token", async () => {
    runAs("store");
    const saved = { secret: process.env.DELHIVERY_WEBHOOK_SECRET, token: process.env.DELHIVERY_API_TOKEN };
    process.env.DELHIVERY_WEBHOOK_SECRET = "a-shared-webhook-secret-of-32-chars-or-more";
    delete process.env.DELHIVERY_API_TOKEN;
    resetEnvCache();
    try {
      const body = JSON.stringify({
        Shipment: {
          AWB: "1234567890123",
          Status: { Status: "In Transit", StatusType: "UD", StatusDateTime: "2026-11-27T10:00:00" },
        },
      });
      const call = (token: string) => {
        const req = request("POST", "/api/webhooks/courier/delhivery", body);
        req.headers.set(DELHIVERY_WEBHOOK_HEADER, token);
        return courierWebhookRoute(req, routeContext({ provider: "delhivery" }));
      };
      expect((await call("wrong")).status).toBe(401);
      const response = await call("a-shared-webhook-secret-of-32-chars-or-more");
      expect(response.status).toBe(200);
      expect(((await response.json()) as { data: unknown }).data).toEqual({ received: 1, duplicate: false });
      expect(await db.webhookEvent.count({ where: { provider: "DELHIVERY", status: "PENDING" } })).toBe(1);
    } finally {
      if (saved.secret === undefined) delete process.env.DELHIVERY_WEBHOOK_SECRET;
      else process.env.DELHIVERY_WEBHOOK_SECRET = saved.secret;
      if (saved.token !== undefined) process.env.DELHIVERY_API_TOKEN = saved.token;
      resetEnvCache();
    }
  });

  it("the admin app answers 404 for the webhooks and stores nothing", async () => {
    runAs("admin");
    const courier = await courierWebhookRoute(
      request("POST", "/api/webhooks/courier/delhivery", "{}"),
      routeContext({ provider: "delhivery" }),
    );
    const razorpay = await razorpayWebhookRoute(request("POST", "/api/webhooks/razorpay", "{}"), routeContext());
    expect([courier.status, razorpay.status]).toEqual([404, 404]);
    expect(await db.webhookEvent.count()).toBe(0);
  });
});

describe("waking the admin app", () => {
  const woken: WorkKind[] = [];

  beforeAll(async () => {
    await startWorkSignalListener({ force: true });
    onWorkSignal("email", () => woken.push("email"));
    onWorkSignal("webhook", () => woken.push("webhook"));
  });

  afterAll(async () => {
    await stopWorkSignalListener();
    onWorkSignal("email", requestEmailDispatch);
    onWorkSignal("webhook", requestWebhookProcessing);
    setEmailTransportForTesting(null);
  });

  beforeEach(() => {
    woken.length = 0;
  });

  /**
   * The signals so far. Signals arrive in commit order and are handled in order, so once this test's own
   * marker signal is in, every signal sent before it has been handled too.
   */
  const MARKER = "test-marker" as WorkKind;
  async function settled(): Promise<WorkKind[]> {
    let arrived = false;
    onWorkSignal(MARKER, () => {
      arrived = true;
    });
    await signalWork(db, MARKER);
    await vi.waitFor(() => expect(arrived).toBe(true), { timeout: 5_000 });
    return [...woken];
  }

  it("signals saved work only: nothing for a transaction that rolled back", async () => {
    await withTransaction(async (tx) => {
      await signalWork(tx, "webhook");
      throw new Error("rolled back");
    }).catch(() => undefined);
    expect(await settled()).toEqual([]);

    await withTransaction((tx) => signalWork(tx, "webhook"));
    expect(await settled()).toEqual(["webhook"]);
  });

  it("is sent once for a stored webhook, and not for a repeated delivery", async () => {
    const event = { provider: "DELHIVERY" as const, eventId: "wake-check", eventType: "tracking", payload: {} };
    await storeWebhookEvent(event);
    await storeWebhookEvent(event);
    await storeWebhookEvent({ ...event, eventId: "wake-check-ignored", handled: false });
    expect(await settled()).toEqual(["webhook"]);
  });

  it("is sent for a queued email, inside the transaction that queues it", async () => {
    const transport: EmailTransport = {
      send: async () => ({ messageId: "<wake@example.test>" }),
      describe: () => ({ from: "Shop <shop@example.test>", host: "smtp.example.test" }),
    };
    setEmailTransportForTesting(transport);
    await createTestAdmin();

    await withTransaction(async (tx) => {
      await queueSecurityAlert(tx, { kind: "NEW_DEVICE_SIGN_IN", eventId: "rolled-back" });
      throw new Error("rolled back");
    }).catch(() => undefined);
    expect(await settled()).toEqual([]);

    await withTransaction((tx) => queueSecurityAlert(tx, { kind: "NEW_DEVICE_SIGN_IN", eventId: "kept" }));
    expect(await settled()).toEqual(["email"]);
    expect(await db.emailMessage.count({ where: { type: "SECURITY_ALERT" } })).toBe(1);
  });

  it("listens again after its connection is cut, and wakes every worker once", async () => {
    await db.$executeRaw`
      SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE datname = current_database() AND query ILIKE 'LISTEN%' AND pid <> pg_backend_pid()`;
    // The first retry waits 5 seconds; then every worker is woken for anything missed meanwhile.
    await vi.waitFor(() => expect([...woken].sort()).toEqual(["email", "webhook"]), { timeout: 15_000, interval: 200 });
    woken.length = 0;
    expect(await settled()).toEqual([]);
  }, 30_000);
});
