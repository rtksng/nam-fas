import { NextRequest } from "next/server";

import { getEnv } from "@/config/env";
import { readBodyBytes } from "@/lib/api/body";
import { handlers } from "@/lib/auth";
import { PayloadTooLargeError } from "@/lib/errors";
import { accessRefusal } from "@/lib/security/cloudflare-access";
import { servesPath } from "@/lib/surface";

/**
 * The admin's sign-in lives on the admin app only (the shop app answers 404: src/lib/surface.ts), and
 * with Cloudflare Access set up, only for requests carrying its signed token.
 */
async function notServedHere(request: NextRequest): Promise<Response | null> {
  if (!servesPath(getEnv().APP_SURFACE, "/api/auth")) return new Response("Not found", { status: 404 });
  return accessRefusal(request.headers, request.nextUrl.pathname);
}

export async function GET(request: NextRequest): Promise<Response> {
  return (await notServedHere(request)) ?? handlers.GET(request);
}

/** Auth.js only ever receives small form posts (sign-in, sign-out, CSRF): nothing bigger is read. */
const MAX_AUTH_BODY_BYTES = 64 * 1024;

export async function POST(request: NextRequest): Promise<Response> {
  const refused = await notServedHere(request);
  if (refused) return refused;
  let body: Uint8Array<ArrayBuffer>;
  try {
    body = await readBodyBytes(request, MAX_AUTH_BODY_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) return new Response("Request body is too large.", { status: 413 });
    throw error;
  }
  return handlers.POST(new NextRequest(request.url, { method: "POST", headers: request.headers, body }));
}
