import type { MetadataRoute } from "next";
import { connection } from "next/server";

import { getEnv } from "@/config/env";
import { storeUrl } from "@/lib/store/base-url";

/**
 * robots.txt, per app: the admin app keeps every crawler out; the shop lets them read the catalog but not
 * the cart, checkout, sign-in or account pages (which are noindex as well).
 */
export default async function robots(): Promise<MetadataRoute.Robots> {
  await connection();
  if (getEnv().APP_SURFACE === "admin") return { rules: { userAgent: "*", disallow: "/" } };
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/account", "/cart", "/checkout", "/sign-in", "/api/", "/admin", "/login"],
    },
    sitemap: storeUrl("/sitemap.xml"),
  };
}
