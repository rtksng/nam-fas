import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import type * as React from "react";

import { AppProviders } from "@/components/providers/app-providers";
import { Toaster } from "@/components/ui/sonner";
import { APP_NAME } from "@/config/constants";
import { getEnv } from "@/config/env";

/**
 * The frame of the admin's pages and its sign-in (the (admin) and (auth) route groups): never indexed,
 * rendered per request (CSP nonces need it, and nothing is prerendered against the database at build
 * time), with the admin's client providers. The shop website's pages get their own frame, so they can
 * be indexed and cached.
 *
 * The shop app answers 404 here too, not only in the proxy: a second lock, should the proxy's matcher
 * ever miss a path.
 */
export const privateMetadata: Metadata = {
  title: { template: `%s | ${APP_NAME}`, default: APP_NAME },
  description: "Manage products, stock, orders, customers and settings for your saree shop.",
  applicationName: APP_NAME,
  robots: { index: false, follow: false },
};

export async function PrivateLayout({ children }: { children: React.ReactNode }) {
  await connection();
  if (getEnv().APP_SURFACE === "store") notFound();
  return (
    <>
      <AppProviders>{children}</AppProviders>
      <Toaster richColors closeButton position="top-right" theme="light" />
    </>
  );
}
