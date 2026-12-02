import { NextResponse, type NextRequest } from "next/server";

import { ROUTES } from "@/config/constants";
import { accessRefusal, needsAccessCheck } from "@/lib/security/cloudflare-access";
import { type AppSurface, pathOwner, servesPath, surfaceFrom } from "@/lib/surface";

/**
 * Runs before every page request, prefetches included (Node.js runtime; API routes have their own door
 * in `apiHandler`):
 * 0. The door (APP_SURFACE, src/lib/surface.ts): the shop app answers 404 for admin pages and the admin
 *    app for shop pages; admin pages are never indexed (X-Robots-Tag). With Cloudflare Access set up
 *    (CF_ACCESS_*), admin pages also need Access's signed token (src/lib/security/cloudflare-access.ts).
 * 1. Optimistic auth redirect for /admin pages when no Auth.js session cookie is present. The real,
 *    database-backed session check happens in the admin layout and in every API handler.
 * 2. Per-request CSP nonce (Next.js applies it to its scripts automatically).
 * Next.js removes the router's own headers (RSC, Next-Router-Prefetch, …) before this runs, so a
 * prefetch cannot be told apart here, and a browser's own prefetch (`Purpose: prefetch`) is a whole page
 * it may show later: every request gets the same treatment.
 */

const SESSION_COOKIE_PREFIXES = ["authjs.session-token", "__Secure-authjs.session-token"];

/** The customer's pages (signed-out visitors go to sign-in first; the real check is in each page). */
const CUSTOMER_PAGES = ["/account", "/checkout"];
const CUSTOMER_COOKIES = ["saree-customer.session_token", "__Secure-saree-customer.session_token"];

function hasCustomerCookie(request: NextRequest): boolean {
  return CUSTOMER_COOKIES.some((name) => request.cookies.has(name));
}

/** What a page may use of the browser's powerful features (next.config.ts sets the same for other paths). */
const PERMISSIONS_ADMIN = "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()";
const PERMISSIONS_SHOP =
  'camera=(), microphone=(), geolocation=(), payment=(self "https://api.razorpay.com" "https://checkout.razorpay.com"), usb=(), interest-cohort=()';

function hasSessionCookie(request: NextRequest): boolean {
  return request.cookies
    .getAll()
    .some((cookie) =>
      SESSION_COOKIE_PREFIXES.some((prefix) => cookie.name === prefix || cookie.name.startsWith(`${prefix}.`)),
    );
}

function imageSources(): string {
  const sources = ["'self'", "data:", "blob:"];
  const publicBase = process.env.S3_PUBLIC_BASE_URL;
  if (process.env.STORAGE_DRIVER === "s3" && publicBase) {
    try {
      sources.push(new URL(publicBase).origin);
    } catch {
      // Invalid URL is reported by env validation at startup.
    }
  }
  return sources.join(" ");
}

/**
 * What the shop's pages load from outside (every shop page: a client-side move to checkout keeps the
 * policy of the page the visit started on): Razorpay Checkout (its script, its payment window and the
 * calls it makes) and Cloudflare Turnstile (the bot check's script and frame). Admin pages get none.
 */
const SHOP_SOURCES = {
  script: ["https://checkout.razorpay.com", "https://challenges.cloudflare.com"],
  frame: ["https://api.razorpay.com", "https://checkout.razorpay.com", "https://challenges.cloudflare.com"],
  connect: ["https://*.razorpay.com"],
  img: ["https://*.razorpay.com"],
};

function buildCsp(nonce: string, shopPage: boolean): string {
  const isDev = process.env.NODE_ENV !== "production";
  const extra = (list: string[]) => (shopPage ? ` ${list.join(" ")}` : "");
  const directives = [
    "default-src 'self'",
    // With 'strict-dynamic', browsers that know it ignore the host list (a nonce'd script may load others).
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${extra(SHOP_SOURCES.script)}${isDev ? " 'unsafe-eval'" : ""}`,
    // Inline style attributes are emitted by UI primitives during SSR; scripts remain nonce-protected.
    "style-src 'self' 'unsafe-inline'",
    `img-src ${imageSources()}${extra(SHOP_SOURCES.img)}`,
    "font-src 'self' data:",
    `connect-src 'self'${extra(SHOP_SOURCES.connect)}${isDev ? " ws: wss:" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `frame-src 'self'${extra(SHOP_SOURCES.frame)}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
  ];
  // Only for real https deployments: a production build served over plain http (e.g. the local e2e
  // run on http://localhost) would otherwise have its own assets upgraded to https and fail to load.
  // The page's own app decides (the shop's address for its pages, the admin's for the admin).
  const ownUrl = (shopPage ? process.env.STORE_URL || process.env.APP_URL : process.env.APP_URL) ?? "";
  if (!isDev && ownUrl.startsWith("https://")) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

export function proxy(request: NextRequest): Response | Promise<Response> {
  const { pathname } = request.nextUrl;
  const surface = surfaceFrom(process.env.APP_SURFACE);

  if (!servesPath(surface, pathname)) {
    return new NextResponse("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  // Cloudflare Access, when set up: the admin's pages only with its valid token.
  if (needsAccessCheck(pathname)) {
    return accessRefusal(request.headers, pathname).then((refused) => refused ?? pageResponse(request, surface));
  }
  return pageResponse(request, surface);
}

function pageResponse(request: NextRequest, surface: AppSurface): Response {
  const { pathname, search } = request.nextUrl;
  // "/" is the shop's home page; the admin app has no shop pages, so it opens the dashboard.
  if (surface === "admin" && pathname === "/") return NextResponse.redirect(new URL(ROUTES.dashboard, request.url));
  const adminPage = pathOwner(pathname) === "admin";

  if (pathname.startsWith("/admin") && !hasSessionCookie(request)) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("callbackUrl", `${pathname}${search}`);
    return NextResponse.redirect(loginUrl);
  }
  // The same for the customer's pages: straight to sign-in, before anything is rendered.
  if (
    CUSTOMER_PAGES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)) &&
    !hasCustomerCookie(request)
  ) {
    const signIn = new URL("/sign-in", request.url);
    signIn.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(signIn);
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const csp = buildCsp(nonce, !adminPage);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("content-security-policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("content-security-policy", csp);
  // Razorpay's window may open a bank's or a UPI app's page and needs to hear back from it, and may use
  // the browser's payment sheet: shop pages allow both for Razorpay; admin pages allow neither.
  response.headers.set("cross-origin-opener-policy", adminPage ? "same-origin" : "same-origin-allow-popups");
  response.headers.set("permissions-policy", adminPage ? PERMISSIONS_ADMIN : PERMISSIONS_SHOP);
  if (adminPage) response.headers.set("x-robots-tag", "noindex, nofollow");
  return response;
}

export const config = {
  matcher: [
    // Every page request, prefetches included (the door must see them). API routes are excluded: they
    // need no CSP nonce, have their own door and auth, and the proxy would buffer (and could truncate)
    // upload bodies.
    "/((?!api/|_next/static|_next/image|media/|favicon.ico|robots.txt).*)",
  ],
};
