import type { NextRequest } from "next/server";

import { getEnv, isCustomerAuthConfigured } from "@/config/env";
import { readBodyBytes } from "@/lib/api/body";
import { AppError, PayloadTooLargeError } from "@/lib/errors";
import { assertSameOrigin, getClientIp } from "@/lib/security/request";
import { servesPath } from "@/lib/surface";
import { customerAuth } from "@/modules/customer-accounts/customer-auth";
import {
  CUSTOMER_AUTH_MAX_BODY_BYTES,
  CUSTOMER_CLIENT_IP_HEADER,
} from "@/modules/customer-accounts/customer-accounts.rules";

/**
 * Website customer sign-in (Better Auth, `/api/customer/auth/*`): on the shop app (or one app for both)
 * and only once BETTER_AUTH_SECRET is set; 404 otherwise. Changes come from the shop's own address only.
 * Better Auth gets the client IP our trusted-proxy rules work out (never a header the client sent) and at
 * most 16 KiB of body.
 */
async function handle(request: NextRequest): Promise<Response> {
  const env = getEnv();
  if (!servesPath(env.APP_SURFACE, request.nextUrl.pathname) || !isCustomerAuthConfigured(env)) {
    return Response.json({ error: { code: "NOT_FOUND", message: "Not found." } }, { status: 404 });
  }
  try {
    assertSameOrigin(request); // as for every other cookie API (Better Auth checks the origin too)
  } catch (error) {
    if (error instanceof AppError) {
      return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status });
    }
    throw error;
  }
  const headers = new Headers(request.headers);
  headers.set(CUSTOMER_CLIENT_IP_HEADER, getClientIp(request.headers));
  let body: Uint8Array<ArrayBuffer> | undefined;
  if (request.method !== "GET" && request.method !== "HEAD") {
    try {
      body = await readBodyBytes(request, CUSTOMER_AUTH_MAX_BODY_BYTES);
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        return Response.json(
          { error: { code: "PAYLOAD_TOO_LARGE", message: "Request body is too large." } },
          { status: 413 },
        );
      }
      throw error;
    }
  }
  const response = await customerAuth().handler(
    new Request(request.url, { method: request.method, headers, body, redirect: "manual" }),
  );
  return withNoStore(response);
}

/** Never cached (some responses, such as redirects, have read-only headers: copy those). */
function withNoStore(response: Response): Response {
  try {
    response.headers.set("cache-control", "no-store");
    return response;
  } catch {
    const headers = new Headers(response.headers);
    headers.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

export { handle as GET, handle as POST };
