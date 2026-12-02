import type { Metadata } from "next";
import type * as React from "react";

import { PrivateLayout, privateMetadata } from "@/components/layouts/private-layout";

export const metadata: Metadata = privateMetadata;

/** The admin pages: never indexed, rendered per request, with the admin's client providers. */
export default function AdminGroupLayout({ children }: { children: React.ReactNode }) {
  return <PrivateLayout>{children}</PrivateLayout>;
}
