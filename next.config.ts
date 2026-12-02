import type { NextConfig } from "next";

const isProduction = process.env.NODE_ENV === "production";

/** Every answer. */
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
  ...(isProduction ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }] : []),
];

/**
 * Answers that are not pages (APIs, images, Next.js's own files). Pages get theirs from the proxy, which
 * lets the shop's pages work with Razorpay's payment windows and keeps the admin's strict.
 */
const strictHeaders = [
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

/** API answers are data, never pages: a strict content policy in case one is ever shown as HTML. */
const apiCsp = {
  key: "Content-Security-Policy",
  value: "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Native / fs-reading packages must stay external to the server bundle.
  serverExternalPackages: ["pdfkit", "@prisma/adapter-pg"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  images: {
    localPatterns: [{ pathname: "/media/**" }],
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/api/:path*", headers: [...strictHeaders, apiCsp] },
      { source: "/media/:path*", headers: strictHeaders },
      { source: "/_next/:path*", headers: strictHeaders },
    ];
  },
};

export default nextConfig;
