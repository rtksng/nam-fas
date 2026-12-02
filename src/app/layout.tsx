import type { Viewport } from "next";

import "./globals.css";

export const viewport: Viewport = {
  colorScheme: "light",
  themeColor: "#f6f3ef",
};

/**
 * The bare frame of every page. The admin's pages and sign-in add their own frame
 * (components/layouts/private-layout.tsx: never indexed, rendered per request, the admin's providers);
 * the shop website will add its own.
 */
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full">
      <body className="min-h-full">{children}</body>
    </html>
  );
}
