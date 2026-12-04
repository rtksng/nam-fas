import { SearchX } from "lucide-react";
import Link from "next/link";

import { EmptyState } from "@/components/shared/empty-state";
import { Button } from "@/components/ui/button";
import { ROUTES } from "@/config/constants";

/** Rendered inside the admin shell when a page calls `notFound()` (e.g. an order that does not exist). */
export default function AdminNotFound() {
  return (
    <div className="flex flex-1 items-start justify-center pt-6 md:pt-12">
      <EmptyState
        className="max-w-xl"
        icon={SearchX}
        titleAs="h1"
        title="We couldn't find that page"
        description="It may have been removed, or the link may be wrong. Use the menu to find what you need."
        action={
          <Button asChild>
            <Link href={ROUTES.dashboard}>Go to dashboard</Link>
          </Button>
        }
      />
    </div>
  );
}
