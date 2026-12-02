/**
 * The two doors of one build (docs/storefront-plan.md §2): the same code runs as the shop app
 * (`APP_SURFACE=store`, www.<domain>) or the admin app (`APP_SURFACE=admin`, admin.<domain>), or as both
 * at once (`all`: development, tests, and a single app before the shop launches). Each app refuses the
 * other's paths: pages in the proxy, APIs in `apiHandler` and the Auth.js route.
 *
 * Pure and dependency-free: the proxy imports it too.
 */

export const APP_SURFACES = ["all", "admin", "store"] as const;
export type AppSurface = (typeof APP_SURFACES)[number];

/** Which app a path belongs to. */
export type PathOwner = "admin" | "store" | "both";

function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

const ADMIN_PREFIXES = ["/admin", "/login", "/api/v1", "/api/auth"];

/**
 * The ways a router might read a path: as sent, and percent-decoded once and twice (`/%61dmin` is
 * `/admin`), each with backslashes as slashes, repeated slashes collapsed and in lower case. A path is
 * the admin's when any reading is, so no spelling of an admin path gets past the shop app's door.
 */
function readings(pathname: string): string[] {
  const found = [pathname];
  let current = pathname;
  for (let round = 0; round < 2 && current.includes("%"); round += 1) {
    try {
      current = decodeURIComponent(current);
    } catch {
      break;
    }
    found.push(current);
  }
  return found.map((path) =>
    path
      .replace(/\\/g, "/")
      .replace(/\/{2,}/g, "/")
      .toLowerCase(),
  );
}

/**
 * Admin: the admin pages, sign-in, the admin API and Auth.js. Shop: the public and customer APIs, the
 * webhooks (Razorpay and the courier call the shop's address; the admin's sits behind Cloudflare Access)
 * and every other page (the website). Both: the health check, public images, Next.js's own files and `/`
 * (the shop's home page, or the admin's redirect to the dashboard).
 */
export function pathOwner(pathname: string): PathOwner {
  if (readings(pathname).some((path) => ADMIN_PREFIXES.some((prefix) => under(path, prefix)))) return "admin";
  if (under(pathname, "/api/public") || under(pathname, "/api/customer") || under(pathname, "/api/webhooks")) {
    return "store";
  }
  if (
    pathname === "/" ||
    pathname === "/api/health" ||
    under(pathname, "/media") ||
    under(pathname, "/_next") ||
    pathname === "/favicon.ico" ||
    pathname === "/robots.txt"
  ) {
    return "both";
  }
  return "store";
}

/** True when the app running as `surface` serves `pathname`. */
export function servesPath(surface: AppSurface, pathname: string): boolean {
  const owner = pathOwner(pathname);
  return surface === "all" || owner === "both" || owner === surface;
}

/** The surface named by APP_SURFACE ("all" when unset or unknown: the env check refuses unknown values). */
export function surfaceFrom(value: string | undefined): AppSurface {
  return (APP_SURFACES as readonly string[]).includes(value ?? "") ? (value as AppSurface) : "all";
}

/** The admin app runs the background workers (emails, Razorpay, webhooks); the shop app never does. */
export function runsWorkers(surface: AppSurface): boolean {
  return surface !== "store";
}
