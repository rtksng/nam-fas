"use client";

import Link from "next/link";
import * as React from "react";

import { ErrorState } from "@/components/shared/error-state";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";

/**
 * Error boundary for admin pages (rendered inside the shell). Shows a friendly message and a retry —
 * never the error details; the digest lets support find the server log entry.
 */
export default function AdminError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest =
    typeof error === "object" && error !== null && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : undefined;

  React.useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex flex-1 items-start justify-center pt-6 md:pt-12">
      <ErrorState
        className="max-w-xl"
        titleAs="h1"
        title="This page could not be loaded"
        message={
          <>
            Something went wrong while loading this page. Please try again — if it keeps happening, note the time and
            contact the person who maintains this system.
            {digest ? <span className="mt-2 block text-xs">Reference: {digest}</span> : null}
          </>
        }
        onRetry={retry}
        actions={
          <Button variant="ghost" asChild>
            <Link href={ROUTES.dashboard}>Go to dashboard</Link>
          </Button>
        }
      />
    </div>
  );
}
