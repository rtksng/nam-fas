"use client";

import Link from "next/link";

import { PageContainer } from "@/components/store/section-heading";
import { Button } from "@/components/ui/button";

/** Something went wrong while showing a shop page: try again, or go somewhere else. */
export default function StoreError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <PageContainer page className="flex flex-col items-center gap-5 text-center">
      <p className="text-sm font-medium tracking-[0.2em] text-primary uppercase">Sorry</p>
      <h1 className="text-4xl">Something went wrong</h1>
      <p className="max-w-md text-muted-foreground">
        This page could not be shown just now. Please try again in a moment.
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        <Button size="lg" className="h-12 px-7 text-sm tracking-[0.04em]" onClick={() => reset()}>
          Try again
        </Button>
        <Button asChild size="lg" variant="outline" className="h-12 px-7 text-sm tracking-[0.04em]">
          <Link href="/">Go to the home page</Link>
        </Button>
      </div>
    </PageContainer>
  );
}
