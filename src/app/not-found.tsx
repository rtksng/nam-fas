import { Compass } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Page not found", robots: { index: false, follow: false } };

/**
 * 404 where neither app's own not-found page applies (rendered inside the bare root layout only): the
 * shop's, the admin's and the API's unknown addresses have their own catch-alls; this one is left for
 * the rest, such as addresses under the admin's sign-in page. It names neither app: "/" is the dashboard
 * on the admin and the home page on the shop. Rendered per request, like every page that carries the CSP
 * nonce.
 */
export default async function NotFound() {
  await connection();
  return (
    <main className="flex min-h-svh items-center justify-center bg-sidebar px-4 py-12">
      <div className="flex w-full max-w-md flex-col items-center gap-5 rounded-2xl border bg-card px-6 py-10 text-center shadow-sm">
        <span className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Compass className="size-6" aria-hidden="true" />
        </span>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium text-primary">Error 404</p>
          <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
          <p className="text-sm text-muted-foreground">
            The page you are looking for does not exist or has been moved. Check the address, or go back to the start.
          </p>
        </div>
        <Button asChild size="lg">
          <Link href="/">Go to the start</Link>
        </Button>
      </div>
    </main>
  );
}
