import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DELETE as deleteAddressRoute, PATCH as patchAddressRoute } from "@/app/api/customer/addresses/[id]/route";
import { GET as addressesRoute, POST as addAddressRoute } from "@/app/api/customer/addresses/route";
import { GET as authGet, POST as authPost } from "@/app/api/customer/auth/[...all]/route";
import { GET as meRoute, PATCH as patchMeRoute } from "@/app/api/customer/me/route";
import { resetEnvCache } from "@/config/env";
import { db } from "@/lib/db";
import { type EmailTransport, type OutgoingEmail, setEmailTransportForTesting } from "@/lib/email/mailer";
import { BusinessRuleError } from "@/lib/errors";
import { CODE_LIMITS } from "@/modules/customer-accounts/customer-accounts.rules";
import { resetCustomerAuthForTesting } from "@/modules/customer-accounts/customer-auth";
import { removeExpiredCustomerAuthRows } from "@/modules/customer-accounts/customer-auth-cleanup";
import { dispatchDueEmails } from "@/modules/notifications/notifications.dispatcher";
import { previewEmailMessage, resendEmail } from "@/modules/notifications/notifications.service";

import { adminContext } from "../helpers/context";
import { ensureSettings, makeCustomer, sampleAddress } from "../helpers/factories";

/**
 * Website customer sign-in (Better Auth) and the customer API (storefront plan section 5; security plan
 * 3.6), through the real routes: a code by email, the session cookie, the profile, the address book.
 */

// The admin session module (Auth.js) is not loaded: these routes never ask for the admin.
vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: async () => null,
  requireAdminPage: async () => {
    throw new Error("requireAdminPage is not used by API routes");
  },
}));

const BASE = "http://localhost:3000";
let ip = 1;

class FakeTransport implements EmailTransport {
  sent: OutgoingEmail[] = [];
  async send(email: OutgoingEmail) {
    this.sent.push(email);
    return { messageId: `<code-${this.sent.length}@example.test>` };
  }
  describe() {
    return { from: "Silk Corner <shop@example.test>", host: "smtp.example.test" };
  }
}

let transport: FakeTransport;

beforeEach(async () => {
  await ensureSettings({ shopName: "Silk Corner" });
  transport = new FakeTransport();
  setEmailTransportForTesting(transport);
  ip += 1;
});

afterEach(() => {
  setEmailTransportForTesting(null);
  process.env.APP_SURFACE = "all";
  resetEnvCache();
});

function request(
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string; origin?: string; ip?: string } = {},
) {
  const headers: Record<string, string> = {
    origin: options.origin ?? BASE,
    "x-forwarded-for": options.ip ?? `198.51.100.${ip}`,
  };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(new URL(path, BASE), {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

const noParams = { params: Promise.resolve({}) };
const auth = (path: string, body: unknown, cookie?: string) =>
  authPost(request("POST", `/api/customer/auth${path}`, { body, cookie }));

/** The code in the newest code email to `email` (still in the outbox: not sent yet). */
async function latestCode(email: string): Promise<string> {
  const row = await db.emailMessage.findFirst({
    where: { type: "CUSTOMER_CODE", toEmail: email },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { payload: true },
  });
  return (row?.payload as { code?: string } | null)?.code ?? "";
}

function sessionCookie(response: Response): string {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("saree-customer.session_token="));
  return cookie ? cookie.split(";")[0]! : "";
}

/** Signs in with an email code, as the website would; returns the session cookie. */
async function signIn(email: string): Promise<string> {
  expect((await auth("/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
  const response = await auth("/sign-in/email-otp", { email, otp: await latestCode(email) });
  expect(response.status).toBe(200);
  const cookie = sessionCookie(response);
  expect(cookie).not.toBe("");
  return cookie;
}

async function json(response: Response) {
  return (await response.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string } };
}

describe("signing in with an email code", () => {
  it("answers alike for any address, stores the code hashed and queues it for the admin app", async () => {
    await makeCustomer({ email: "known@example.test" });
    const unknown = await auth("/email-otp/send-verification-otp", { email: "New@Example.test", type: "sign-in" });
    const known = await auth("/email-otp/send-verification-otp", { email: "known@example.test", type: "sign-in" });
    expect([unknown.status, known.status]).toEqual([200, 200]);
    expect(await unknown.json()).toEqual(await known.json());

    const code = await latestCode("new@example.test");
    expect(code).toMatch(/^[0-9]{6}$/);
    const stored = await db.customerVerification.findMany({ select: { value: true } });
    expect(stored).toHaveLength(2);
    expect(stored.map((row) => row.value)).not.toContain(code);
    expect(await db.customerUser.count()).toBe(0);
  });

  it("signs in with the right code, makes the account, and the session works for the customer API", async () => {
    const cookie = await signIn("ananya@example.test");
    expect(await db.customerUser.findFirst({ select: { email: true, emailVerified: true, customerId: true } })).toEqual(
      {
        email: "ananya@example.test",
        emailVerified: true,
        customerId: null,
      },
    );
    const me = await meRoute(request("GET", "/api/customer/me", { cookie }), noParams);
    expect(me.status).toBe(200);
    expect((await json(me)).data).toEqual({
      name: "",
      email: "ananya@example.test",
      emailVerified: true,
      phone: null,
      profileComplete: false,
    });
    expect(me.headers.get("cache-control")).toBe("no-store");
    expect((await meRoute(request("GET", "/api/customer/me"), noParams)).status).toBe(401);
  });

  it("allows three tries of a code, then wants a new one", async () => {
    const email = "tries@example.test";
    await auth("/email-otp/send-verification-otp", { email, type: "sign-in" });
    const code = await latestCode(email);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect((await auth("/sign-in/email-otp", { email, otp: wrong })).status).toBeGreaterThanOrEqual(400);
    }
    expect((await auth("/sign-in/email-otp", { email, otp: code })).status).toBeGreaterThanOrEqual(400);
    expect(await db.customerUser.count()).toBe(0);
  });

  it("sends at most one code a minute to an address", async () => {
    const email = "patient@example.test";
    expect((await auth("/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
    const again = await auth("/email-otp/send-verification-otp", { email, type: "sign-in" });
    expect(again.status).toBe(429);
    expect(await db.emailMessage.count({ where: { type: "CUSTOMER_CODE", toEmail: email } })).toBe(1);
  });

  it("keeps the unused endpoints off, and no stranger can spend an address's codes", async () => {
    for (const path of [
      "/email-otp/request-password-reset",
      "/forget-password/email-otp",
      "/email-otp/reset-password",
      "/sign-up/email",
      "/update-user",
      "/list-sessions",
    ]) {
      expect((await auth(path, { email: "victim@example.test" })).status, path).toBe(404);
    }
    expect(
      (await auth("/email-otp/send-verification-otp", { email: "victim@example.test", type: "forget-password" }))
        .status,
    ).toBe(400);
    expect((await auth("/email-otp/request-email-change", { newEmail: "victim@example.test" })).status).toBe(401);
    // Nothing was counted against the address: its own sign-in codes still go out.
    expect(await db.rateLimitBucket.count({ where: { key: { contains: "victim@example.test" } } })).toBe(0);
  });

  it("treats an unverified account as signed out, and ends a session 30 days after its sign-in", async () => {
    const cookie = await signIn("thirty@example.test");
    const me = () => meRoute(request("GET", "/api/customer/me", { cookie }), noParams);
    await db.customerUser.updateMany({ where: { email: "thirty@example.test" }, data: { emailVerified: false } });
    expect((await me()).status).toBe(401);
    await db.customerUser.updateMany({ where: { email: "thirty@example.test" }, data: { emailVerified: true } });
    expect((await me()).status).toBe(200);
    await db.customerSession.updateMany({ data: { createdAt: new Date(Date.now() - 31 * 24 * 60 * 60_000) } });
    expect((await me()).status).toBe(401);
    expect(await db.customerSession.count()).toBe(0);
  });

  it("signs out everywhere", async () => {
    const cookie = await signIn("leaving@example.test");
    expect((await auth("/revoke-sessions", {}, cookie)).status).toBe(200);
    expect((await meRoute(request("GET", "/api/customer/me", { cookie }), noParams)).status).toBe(401);
    expect(await db.customerSession.count()).toBe(0);
  });

  it("says so plainly when email is not set up, and counts nothing", async () => {
    setEmailTransportForTesting(null);
    const refused = await auth("/email-otp/send-verification-otp", { email: "nomail@example.test", type: "sign-in" });
    expect(refused.status).toBe(503);
    expect(await db.emailMessage.count()).toBe(0);
    setEmailTransportForTesting(transport);
    expect(
      (await auth("/email-otp/send-verification-otp", { email: "nomail@example.test", type: "sign-in" })).status,
    ).toBe(200);
    expect(await latestCode("nomail@example.test")).toMatch(/^\d{6}$/);
  });

  it("is only on the shop app, and only with its secret", async () => {
    process.env.APP_SURFACE = "admin";
    resetEnvCache();
    expect((await authGet(request("GET", "/api/customer/auth/get-session"))).status).toBe(404);
    expect((await meRoute(request("GET", "/api/customer/me"), noParams)).status).toBe(404);

    process.env.APP_SURFACE = "all";
    const secret = process.env.BETTER_AUTH_SECRET;
    process.env.BETTER_AUTH_SECRET = "";
    resetEnvCache();
    try {
      expect((await authGet(request("GET", "/api/customer/auth/get-session"))).status).toBe(404);
    } finally {
      process.env.BETTER_AUTH_SECRET = secret;
      resetEnvCache();
      resetCustomerAuthForTesting();
    }
  });
});

describe("the code limits", () => {
  const PAUSED = "Sign-in codes cannot be sent right now. Please try again later.";

  /** Asks for a sign-in code from a network of its own (one per number, 1 to 254). */
  const askForCode = (email: unknown, network: number) =>
    authPost(
      request("POST", "/api/customer/auth/email-otp/send-verification-otp", {
        body: { email, type: "sign-in" },
        ip: `203.0.113.${network}`,
      }),
    );
  const codesTo = (email: string) => db.emailMessage.count({ where: { type: "CUSTOMER_CODE", toEmail: email } });
  /** Everything a limit has counted, whichever window it fell in. */
  const counted = async (key: string) =>
    (await db.rateLimitBucket.aggregate({ where: { key }, _sum: { count: true } }))._sum.count ?? 0;
  const anAccount = (email: string) => db.customerUser.create({ data: { email, emailVerified: true } });

  it("refuses junk addresses with Better Auth's own answer, before anything is counted", async () => {
    const junk = ["not-an-email", "someone@example", "a@b.c", "<script>@example.test", " spaced@example.test", ""];
    for (const [index, email] of junk.entries()) {
      const response = await askForCode(email, index + 1);
      expect(response.status, JSON.stringify(email)).toBe(400);
      expect(await response.json()).toMatchObject({ code: "INVALID_EMAIL", message: "Invalid email" });
    }
    expect((await askForCode(42, junk.length + 1)).status).toBe(400);
    expect(await db.rateLimitBucket.count({ where: { key: { startsWith: "customer-code:" } } })).toBe(0);
    expect(await db.emailMessage.count()).toBe(0);

    // Nor does a junk new address count when a signed-in customer changes their email.
    const cookie = await signIn("changing@example.test");
    const limits = () =>
      db.rateLimitBucket.findMany({
        where: { key: { startsWith: "customer-code:" } },
        orderBy: [{ key: "asc" }, { windowStart: "asc" }],
        select: { key: true, windowStart: true, count: true },
      });
    const before = await limits();
    const change = await auth("/email-otp/request-email-change", { newEmail: "not-an-email", otp: "123456" }, cookie);
    expect(change.status).toBe(400);
    expect(await change.json()).toMatchObject({ code: "INVALID_EMAIL" });
    expect(await limits()).toEqual(before);
  });

  it("still sends at most ten codes a day to an address", async () => {
    const email = "daily@example.test";
    for (let code = 1; code <= 11; code += 1) {
      // A minute apart each time (the minute has its own test), each from a network of its own.
      await db.rateLimitBucket.deleteMany({ where: { key: { startsWith: "customer-code:email:" } } });
      expect((await askForCode(email, code)).status, `code ${code}`).toBe(code <= 10 ? 200 : 429);
    }
    expect(await codesTo(email)).toBe(10);
  });

  it("still sends at most fifty codes a day from one network", async () => {
    // To existing customers, so that only the network's limit is in the way.
    await db.customerUser.createMany({
      data: Array.from({ length: 51 }, (_, index) => ({ email: `regular-${index}@example.test`, emailVerified: true })),
    });
    for (let index = 0; index < 51; index += 1) {
      await db.customerRateLimit.deleteMany({}); // Better Auth's own three a minute from one network
      const response = await askForCode(`regular-${index}@example.test`, 1);
      expect(response.status, `code ${index + 1}`).toBe(index < 50 ? 200 : 429);
    }
    expect(await db.emailMessage.count({ where: { type: "CUSTOMER_CODE" } })).toBe(50);
  });

  it("keeps codes for existing customers once made-up addresses have used up their share of the hour", async () => {
    await anAccount("regular@example.test");
    const share = CODE_LIMITS.newAddressesPerHour;
    // Made-up addresses from many networks, each network well within its own limit.
    for (let network = 1; network <= share; network += 1) {
      expect((await askForCode(`made-up-${network}@example.test`, network)).status, `code ${network}`).toBe(200);
    }
    const refused = await askForCode("one-more@example.test", share + 1);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ message: PAUSED });
    expect(await codesTo("one-more@example.test")).toBe(0);
    // The refused code did not count against the whole shop's codes.
    expect(await counted("customer-code:all-hour")).toBe(share);

    // An existing customer still gets a code, and signs in with it.
    expect((await askForCode("regular@example.test", share + 2)).status).toBe(200);
    const signedIn = await auth("/sign-in/email-otp", {
      email: "regular@example.test",
      otp: await latestCode("regular@example.test"),
    });
    expect(signedIn.status).toBe(200);
    expect(sessionCookie(signedIn)).not.toBe("");
    // That code counted only against the whole shop's codes, not the new addresses' share.
    expect(await counted("customer-code:all-hour")).toBe(share + 1);
    expect(await counted("customer-code:new-hour")).toBe(share + 1);
  });

  it("keeps codes for existing customers once made-up addresses have used up their share of the day", async () => {
    await anAccount("regular@example.test");
    expect((await askForCode("first@example.test", 1)).status).toBe(200);
    // As if made-up addresses had used up the day's share earlier on (the hour's share is fresh).
    await db.rateLimitBucket.updateMany({
      where: { key: "customer-code:new-day" },
      data: { count: CODE_LIMITS.newAddressesPerDay },
    });
    const refused = await askForCode("one-more@example.test", 2);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toMatchObject({ message: PAUSED });
    expect((await askForCode("regular@example.test", 3)).status).toBe(200);
    expect(await codesTo("regular@example.test")).toBe(1);
    expect(await counted("customer-code:all-day")).toBe(2);
  });

  it("pauses everyone's codes with the same answer once the whole shop's are used up", async () => {
    await anAccount("regular@example.test");
    expect((await askForCode("first@example.test", 1)).status).toBe(200);
    await db.rateLimitBucket.updateMany({
      where: { key: "customer-code:all-day" },
      data: { count: CODE_LIMITS.allPerDay },
    });
    for (const [index, email] of ["regular@example.test", "new@example.test"].entries()) {
      const response = await askForCode(email, index + 2);
      expect(response.status, email).toBe(503);
      expect(await response.json()).toMatchObject({ message: PAUSED });
    }
    expect(await codesTo("regular@example.test")).toBe(0);
  });
});

describe("clean-up", () => {
  it("removes expired sessions, expired codes and old rate-limit counters, and nothing current", async () => {
    const cookie = await signIn("tidy@example.test");
    expect(cookie).not.toBe("");
    await auth("/email-otp/send-verification-otp", { email: "pending@example.test", type: "sign-in" });
    const now = new Date();
    // A code email from 31 days ago: the email log forgets it (the code itself was wiped when sent).
    await db.emailMessage.create({
      data: {
        type: "CUSTOMER_CODE",
        toEmail: "old@example.test",
        status: "SENT",
        payload: { purpose: "sign-in" },
        dedupeKey: "CUSTOMER_CODE:old-one",
        createdAt: new Date(now.getTime() - 31 * 24 * 60 * 60_000),
      },
    });
    expect(await removeExpiredCustomerAuthRows(now)).toEqual({ sessions: 0, codes: 0, rateLimits: 0, codeEmails: 1 });
    const later = new Date(now.getTime() + 8 * 24 * 60 * 60_000);
    const removed = await removeExpiredCustomerAuthRows(later);
    expect(removed.sessions).toBe(1);
    expect(removed.codes).toBeGreaterThanOrEqual(1);
    expect(removed.rateLimits).toBeGreaterThanOrEqual(1);
    expect(removed.codeEmails).toBe(0);
    expect(await db.customerSession.count()).toBe(0);
    // The two recent ones (the sign-in's and the pending one) stay.
    expect(await db.emailMessage.count({ where: { type: "CUSTOMER_CODE" } })).toBe(2);
  });
});

describe("the code email", () => {
  it("is sent by the admin app's sender, then wiped; never shown in the admin and never sent again", async () => {
    await auth("/email-otp/send-verification-otp", { email: "mail@example.test", type: "sign-in" });
    const code = await latestCode("mail@example.test");
    const row = await db.emailMessage.findFirstOrThrow({ where: { type: "CUSTOMER_CODE" }, select: { id: true } });
    await expect(previewEmailMessage(row.id)).rejects.toBeInstanceOf(BusinessRuleError);

    expect(await dispatchDueEmails()).toMatchObject({ sent: 1 });
    expect(transport.sent[0]?.subject).toBe(`${code} is your sign-in code for Silk Corner`);
    expect(transport.sent[0]?.text).toContain(code);
    expect(transport.sent[0]?.to).toBe("mail@example.test");
    const sent = await db.emailMessage.findUniqueOrThrow({
      where: { id: row.id },
      select: { status: true, payload: true },
    });
    expect(sent).toEqual({ status: "SENT", payload: { purpose: "sign-in" } });
    await expect(resendEmail(row.id, {}, await adminContext())).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it("is held back past the sender's own limits, and the owner is told", async () => {
    await adminContext(); // the owner, who gets the alert
    // As if the shop app had been tampered with: far more codes than its own limits let through.
    const sentAt = new Date(Date.now() - 10 * 60_000);
    const sentCode = (toEmail: string, index: number) => ({
      type: "CUSTOMER_CODE" as const,
      toEmail,
      status: "SENT" as const,
      payload: { purpose: "sign-in" },
      dedupeKey: `CUSTOMER_CODE:planted-${toEmail}-${index}`,
      sentAt,
    });
    await db.emailMessage.createMany({
      data: Array.from({ length: 20 }, (_, index) => sentCode("Victim@Example.test", index)),
    });
    await auth("/email-otp/send-verification-otp", { email: "victim@example.test", type: "sign-in" });
    expect(await dispatchDueEmails()).toMatchObject({ skipped: 1 });
    expect(transport.sent.filter((email) => email.to === "victim@example.test")).toHaveLength(0);
    const held = await db.emailMessage.findFirstOrThrow({
      where: { type: "CUSTOMER_CODE", toEmail: "victim@example.test", status: "SKIPPED" },
      select: { lastError: true, payload: true },
    });
    expect(held).toEqual({ lastError: expect.stringMatching(/^Held back/), payload: { purpose: "sign-in" } });
    // The owner's alert, queued meanwhile, goes out with the next run (one an hour, however many are held).
    await dispatchDueEmails();
    const alerts = () => transport.sent.filter((email) => /sign-in code emails were held back/.test(email.subject));
    expect(alerts()).toHaveLength(1);

    // The whole shop: 120 in the last hour holds back anyone's code.
    await db.emailMessage.createMany({
      data: Array.from({ length: 100 }, (_, index) => sentCode(`someone-${index}@example.test`, index)),
    });
    await auth("/email-otp/send-verification-otp", { email: "fresh@example.test", type: "sign-in" });
    expect(await dispatchDueEmails()).toMatchObject({ sent: 0, skipped: 1 });
    expect(transport.sent.filter((email) => email.to === "fresh@example.test")).toHaveLength(0);
    expect(await dispatchDueEmails()).toMatchObject({ sent: 0 });
    expect(alerts()).toHaveLength(1);
  });

  it("counts only the address's own codes: an underscore in it is a character, not a wildcard", async () => {
    await adminContext();
    const sentAt = new Date(Date.now() - 10 * 60_000);
    await db.emailMessage.createMany({
      data: Array.from({ length: 20 }, (_, index) => ({
        type: "CUSTOMER_CODE" as const,
        toEmail: "anna.k@example.test",
        status: "SENT" as const,
        payload: { purpose: "sign-in" },
        dedupeKey: `CUSTOMER_CODE:planted-anna-${index}`,
        sentAt,
      })),
    });
    // "anna_k" read as a pattern would match "anna.k" (20 codes today) and hold this one back.
    await auth("/email-otp/send-verification-otp", { email: "anna_k@example.test", type: "sign-in" });
    expect(await dispatchDueEmails()).toMatchObject({ sent: 1, skipped: 0 });
    expect(transport.sent.at(-1)?.to).toBe("anna_k@example.test");
  });

  it("is not sent once the code has expired", async () => {
    await auth("/email-otp/send-verification-otp", { email: "late@example.test", type: "sign-in" });
    await db.emailMessage.updateMany({
      where: { type: "CUSTOMER_CODE" },
      data: { createdAt: new Date(Date.now() - 6 * 60_000) },
    });
    expect(await dispatchDueEmails()).toMatchObject({ sent: 0, skipped: 1 });
    expect(transport.sent).toHaveLength(0);
    const row = await db.emailMessage.findFirstOrThrow({ where: { type: "CUSTOMER_CODE" }, select: { payload: true } });
    expect(row.payload).toEqual({ purpose: "sign-in" });
  });
});

describe("the profile and the shop's customers", () => {
  it("creates the customer when the name and phone are first saved, with the customer as the actor", async () => {
    const cookie = await signIn("meera@example.test");
    const incomplete = await patchMeRoute(
      request("PATCH", "/api/customer/me", { cookie, body: { name: "Meera" } }),
      noParams,
    );
    expect(incomplete.status).toBe(400);

    const saved = await patchMeRoute(
      request("PATCH", "/api/customer/me", { cookie, body: { name: "Meera Iyer", phone: "98765 43210" } }),
      noParams,
    );
    expect(saved.status).toBe(200);
    expect((await json(saved)).data).toMatchObject({
      name: "Meera Iyer",
      phone: "+919876543210",
      profileComplete: true,
    });
    const customer = await db.customer.findFirstOrThrow({ select: { id: true, email: true, name: true } });
    expect(customer).toMatchObject({ email: "meera@example.test", name: "Meera Iyer" });
    expect(await db.customerUser.findFirst({ select: { customerId: true } })).toEqual({ customerId: customer.id });
    const audit = await db.auditLog.findMany({
      where: { entityId: customer.id },
      select: { action: true, adminId: true, customerId: true },
    });
    expect(audit).toEqual(
      expect.arrayContaining([
        { action: "customer.created", adminId: null, customerId: customer.id },
        { action: "customer.account_linked", adminId: null, customerId: customer.id },
      ]),
    );

    const renamed = await patchMeRoute(
      request("PATCH", "/api/customer/me", { cookie, body: { name: "Meera K" } }),
      noParams,
    );
    expect((await json(renamed)).data).toMatchObject({ name: "Meera K", phone: "+919876543210" });
    expect((await db.customerUser.findFirstOrThrow({ select: { name: true } })).name).toBe("Meera K");
  });

  it("links to the one customer with the same verified email, and only then", async () => {
    const whatsapp = await makeCustomer({
      name: "Kavya (WhatsApp)",
      email: "kavya@example.test",
      phone: "+919000000001",
    });
    const cookie = await signIn("kavya@example.test");
    const me = await json(await meRoute(request("GET", "/api/customer/me", { cookie }), noParams));
    expect(me.data).toMatchObject({ name: "Kavya (WhatsApp)", phone: "+919000000001", profileComplete: true });
    expect((await db.customerUser.findFirstOrThrow({ select: { customerId: true } })).customerId).toBe(whatsapp.id);

    // Two customers with one email: nobody is linked; saving the profile makes a new customer.
    await makeCustomer({ email: "twins@example.test" });
    await makeCustomer({ email: "twins@example.test" });
    const twin = await signIn("twins@example.test");
    const twinMe = await json(await meRoute(request("GET", "/api/customer/me", { cookie: twin }), noParams));
    expect(twinMe.data).toMatchObject({ profileComplete: false });
  });

  it("keeps the customer's email in step with the account's", async () => {
    const cookie = await signIn("old@example.test");
    await patchMeRoute(
      request("PATCH", "/api/customer/me", { cookie, body: { name: "Asha", phone: "9876543211" } }),
      noParams,
    );
    await db.customerUser.updateMany({ data: { email: "new@example.test" } });
    await meRoute(request("GET", "/api/customer/me", { cookie }), noParams);
    expect((await db.customer.findFirstOrThrow({ select: { email: true } })).email).toBe("new@example.test");
  });

  it("changes the email only with a code to the current address and one to the new address", async () => {
    const cookie = await signIn("before@example.test");
    await patchMeRoute(
      request("PATCH", "/api/customer/me", { cookie, body: { name: "Asha", phone: "9876543212" } }),
      noParams,
    );
    // The session alone is not enough, and nothing is sent to the new address.
    const alone = await auth("/email-otp/request-email-change", { newEmail: "after@example.test" }, cookie);
    expect(alone.status).toBe(400);
    expect(await latestCode("after@example.test")).toBe("");

    // A code to the current address (the sign-in code was sent less than a minute ago: let the minute pass).
    await db.rateLimitBucket.deleteMany({ where: { key: { startsWith: "customer-code:email:" } } });
    // Only the signed-in customer may ask for it, and only for their own address.
    const forCurrent = { email: "before@example.test", type: "email-verification" };
    expect((await auth("/email-otp/send-verification-otp", forCurrent)).status).toBe(400);
    expect(
      (await auth("/email-otp/send-verification-otp", { ...forCurrent, email: "someone@example.test" }, cookie)).status,
    ).toBe(400);
    await db.customerRateLimit.deleteMany({}); // Better Auth's own three a minute, spent by the refusals above
    const toCurrent = await auth("/email-otp/send-verification-otp", forCurrent, cookie);
    expect(toCurrent.status).toBe(200);
    const current = await latestCode("before@example.test");
    const wrong = current === "000000" ? "111111" : "000000";
    const mistyped = await auth(
      "/email-otp/request-email-change",
      { newEmail: "after@example.test", otp: wrong },
      cookie,
    );
    expect(mistyped.status).toBe(400);
    expect(await latestCode("after@example.test")).toBe("");

    // The right code (no minute to wait after a mistake), then the code sent to the new address.
    const requested = await auth(
      "/email-otp/request-email-change",
      { newEmail: "after@example.test", otp: current },
      cookie,
    );
    expect(requested.status).toBe(200);
    const next = await latestCode("after@example.test");
    expect(next).toMatch(/^\d{6}$/);
    const changed = await auth("/email-otp/change-email", { newEmail: "after@example.test", otp: next }, cookie);
    expect(changed.status).toBe(200);

    // The shop's customer follows at once; the profile shows the new address.
    expect((await db.customer.findFirstOrThrow({ select: { email: true } })).email).toBe("after@example.test");
    const me = await json(
      await meRoute(request("GET", "/api/customer/me", { cookie: sessionCookie(changed) || cookie }), noParams),
    );
    expect(me.data).toMatchObject({ email: "after@example.test", emailVerified: true });
    const purposes = await db.emailMessage.findMany({
      where: { type: "CUSTOMER_CODE" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { toEmail: true, payload: true },
    });
    expect(purposes.map((row) => [row.toEmail, (row.payload as { purpose: string }).purpose])).toEqual([
      ["before@example.test", "sign-in"],
      ["before@example.test", "email-verification"],
      ["after@example.test", "change-email"],
    ]);
  });
});

describe("the address book", () => {
  it("adds, lists, changes and deletes the customer's own addresses, and never another's", async () => {
    const cookie = await signIn("home@example.test");
    const early = await addAddressRoute(
      request("POST", "/api/customer/addresses", { cookie, body: sampleAddress }),
      noParams,
    );
    expect(early.status).toBe(422);
    await patchMeRoute(
      request("PATCH", "/api/customer/me", { cookie, body: { name: "Divya", phone: "9876543212" } }),
      noParams,
    );

    const added = await addAddressRoute(
      request("POST", "/api/customer/addresses", { cookie, body: { ...sampleAddress, label: "Home" } }),
      noParams,
    );
    expect(added.status).toBe(201);
    const address = (await json(added)).data as { id: string; isDefault: boolean };
    expect(address.isDefault).toBe(true);
    const listed = await json(await addressesRoute(request("GET", "/api/customer/addresses", { cookie }), noParams));
    expect((listed.data as unknown as { id: string }[]).map((row) => row.id)).toEqual([address.id]);

    const changed = await patchAddressRoute(
      request("PATCH", `/api/customer/addresses/${address.id}`, { cookie, body: { landmark: "Near the temple" } }),
      { params: Promise.resolve({ id: address.id }) },
    );
    expect((await json(changed)).data).toMatchObject({ landmark: "Near the temple" });

    // Another customer's address: as if it did not exist.
    const other = await makeCustomer();
    const foreign = await db.customerAddress.create({
      data: {
        customerId: other.id,
        name: "Other",
        phone: "+919000000009",
        line1: "1 Lane",
        city: "Pune",
        state: "Maharashtra",
        pincode: "411001",
      },
    });
    const peek = await patchAddressRoute(
      request("PATCH", `/api/customer/addresses/${foreign.id}`, { cookie, body: { landmark: "x" } }),
      { params: Promise.resolve({ id: foreign.id }) },
    );
    expect(peek.status).toBe(404);
    const removeForeign = await deleteAddressRoute(
      request("DELETE", `/api/customer/addresses/${foreign.id}`, { cookie }),
      {
        params: Promise.resolve({ id: foreign.id }),
      },
    );
    expect(removeForeign.status).toBe(404);

    const removed = await deleteAddressRoute(request("DELETE", `/api/customer/addresses/${address.id}`, { cookie }), {
      params: Promise.resolve({ id: address.id }),
    });
    expect((await json(removed)).data).toEqual({ deletedId: address.id, defaultAddressId: null });
    expect(await db.customerAddress.count({ where: { customerId: other.id } })).toBe(1);
  });

  it("keeps at most 20 saved addresses per customer", async () => {
    const cookie = await signIn("many@example.test");
    await patchMeRoute(
      request("PATCH", "/api/customer/me", { cookie, body: { name: "Meena", phone: "9876543219" } }),
      noParams,
    );
    const add = (line1: string) =>
      addAddressRoute(
        request("POST", "/api/customer/addresses", { cookie, body: { ...sampleAddress, line1 } }),
        noParams,
      );
    for (let index = 1; index <= 20; index += 1) {
      expect((await add(`${index} Temple Street`)).status).toBe(201);
    }
    const tooMany = await add("21 Temple Street");
    expect(tooMany.status).toBe(422);
    expect((await json(tooMany)).error).toMatchObject({ message: expect.stringMatching(/up to 20 addresses/) });
  });

  it("refuses changes from another site", async () => {
    const cookie = await signIn("csrf@example.test");
    const response = await patchMeRoute(
      request("PATCH", "/api/customer/me", {
        cookie,
        origin: "https://evil.example",
        body: { name: "X", phone: "9876543213" },
      }),
      noParams,
    );
    expect(response.status).toBe(403);
    // Sign-in's own routes too: another site can neither sign the customer out nor ask for codes.
    const signOut = await authPost(
      request("POST", "/api/customer/auth/revoke-sessions", { cookie, origin: "https://evil.example", body: {} }),
    );
    expect(signOut.status).toBe(403);
    const code = await authPost(
      request("POST", "/api/customer/auth/email-otp/send-verification-otp", {
        origin: "https://evil.example",
        body: { email: "csrf@example.test", type: "sign-in" },
      }),
    );
    expect(code.status).toBe(403);
    expect((await meRoute(request("GET", "/api/customer/me", { cookie }), noParams)).status).toBe(200);
  });
});
