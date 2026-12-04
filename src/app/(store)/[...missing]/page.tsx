import type { Metadata } from "next";
import { notFound } from "next/navigation";

/** The tab and a screen reader say what happened, not the home page's title (2.4.2). */
export const metadata: Metadata = { title: "Page not found", robots: { index: false, follow: false } };

/**
 * Any other address on the shop: the shop's own not-found page, inside its header and footer (Next.js
 * would otherwise show the bare page shared with the admin, with no way back into the shop). Real routes
 * always take precedence over this catch-all; the admin's addresses, sign-in and the API have their own.
 */
export default function StoreMissingPage(): never {
  notFound();
}
