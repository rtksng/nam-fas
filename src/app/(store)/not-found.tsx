import Link from "next/link";

import { PageContainer } from "@/components/store/section-heading";
import { Button } from "@/components/ui/button";

/**
 * A saree, category or order that does not exist (or is no longer on sale), inside the shop's frame.
 * Its title comes from the page that called notFound() (metadata here is not used for those).
 */
export default function StoreNotFound() {
  return (
    <PageContainer page className="flex flex-col items-center gap-5 text-center">
      <p className="text-sm font-medium tracking-[0.2em] text-primary uppercase">Not found</p>
      <h1 className="text-4xl sm:text-5xl">We could not find that page</h1>
      <p className="max-w-md text-muted-foreground">
        The saree may have sold out and been taken off the shop, or the address may have a typo.
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        <Button asChild size="lg" className="h-12 px-7 text-sm tracking-[0.04em]">
          <Link href="/sarees">Browse all sarees</Link>
        </Button>
        <Button asChild size="lg" variant="outline" className="h-12 px-7 text-sm tracking-[0.04em]">
          <Link href="/">Go to the home page</Link>
        </Button>
      </div>
    </PageContainer>
  );
}
