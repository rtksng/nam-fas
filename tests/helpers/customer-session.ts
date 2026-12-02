import { NextRequest } from "next/server";
import { expect } from "vitest";

import { POST as addAddressRoute } from "@/app/api/customer/addresses/route";
import { POST as authPost } from "@/app/api/customer/auth/[...all]/route";
import { PATCH as patchMeRoute } from "@/app/api/customer/me/route";
import { db } from "@/lib/db";

import { sampleAddress } from "./factories";

/**
 * A website customer signed in the way the shop's pages do it, through the real routes: a code by
 * email, the session cookie, then the name, phone and an address (integration tests). Needs a test
 * email transport (setEmailTransportForTesting) so codes can be queued.
 */

export const STORE_BASE = "http://localhost:3000";
export const noParams = { params: Promise.resolve({}) };
export const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

let ip = 40;

/** A new client address for the next test (the per-network code limits). */
export function nextClientIp(): void {
  ip = ip >= 250 ? 41 : ip + 1;
}

export function customerRequest(
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string; origin?: string; headers?: Record<string, string> } = {},
): NextRequest {
  const headers: Record<string, string> = {
    origin: options.origin ?? STORE_BASE,
    "x-forwarded-for": `198.51.100.${ip}`,
    ...options.headers,
  };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(new URL(path, STORE_BASE), {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

/** The code in the newest code email to `email` (still in the outbox: not sent yet). */
export async function latestCode(email: string): Promise<string> {
  const row = await db.emailMessage.findFirst({
    where: { type: "CUSTOMER_CODE", toEmail: email },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { payload: true },
  });
  return (row?.payload as { code?: string } | null)?.code ?? "";
}

export function sessionCookie(response: Response): string {
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("saree-customer.session_token="));
  return cookie ? cookie.split(";")[0]! : "";
}

const auth = (path: string, body: unknown, cookie?: string) =>
  authPost(customerRequest("POST", `/api/customer/auth${path}`, { body, cookie }));

/** Signs in with an email code; returns the session cookie. */
export async function signInCustomer(email: string): Promise<string> {
  expect((await auth("/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
  const response = await auth("/sign-in/email-otp", { email, otp: await latestCode(email) });
  expect(response.status).toBe(200);
  const cookie = sessionCookie(response);
  expect(cookie).not.toBe("");
  return cookie;
}

export interface SignedInCustomer {
  cookie: string;
  customerId: string;
  addressId: string;
  email: string;
}

/** Signs in, saves a name and phone (that creates the customer) and one address. */
export async function signedInCustomer(
  email: string,
  profile: { name: string; phone: string } = { name: "Asha Rao", phone: "9876543210" },
): Promise<SignedInCustomer> {
  const cookie = await signInCustomer(email);
  const me = await patchMeRoute(customerRequest("PATCH", "/api/customer/me", { cookie, body: profile }), noParams);
  expect(me.status).toBe(200);
  const address = await addAddressRoute(
    customerRequest("POST", "/api/customer/addresses", { cookie, body: { ...sampleAddress, name: profile.name } }),
    noParams,
  );
  expect(address.status).toBe(201);
  const addressId = ((await address.json()) as { data: { id: string } }).data.id;
  const account = await db.customerUser.findUniqueOrThrow({ where: { email }, select: { customerId: true } });
  return { cookie, customerId: account.customerId!, addressId, email };
}
