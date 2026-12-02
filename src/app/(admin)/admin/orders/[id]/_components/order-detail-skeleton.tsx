import { CardSkeleton } from "@/components/shared/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

/** Placeholder for the whole order detail page (header, main column and side column). */
export function OrderDetailSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <div
        role="status"
        aria-label="Loading order"
        className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between"
      >
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-24" />
          <div className="flex items-center gap-3">
            <Skeleton className="h-7 w-48" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
          <Skeleton className="h-4 w-72 max-w-full" />
          <div className="flex gap-3">
            <Skeleton className="h-5 w-32 rounded-full" />
            <Skeleton className="h-5 w-32 rounded-full" />
          </div>
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-9 w-32" />
          <Skeleton className="h-9 w-24" />
          <Skeleton className="h-9 w-20" />
        </div>
        <span className="sr-only">Loading order…</span>
      </div>
      {/* Decorative: the status above announces "Loading order" once; each card would otherwise announce "Loading". */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3 lg:items-start" aria-hidden="true">
        <div className="flex flex-col gap-6 lg:col-span-2">
          <CardSkeleton lines={6} />
          <CardSkeleton lines={4} />
          <CardSkeleton lines={3} />
        </div>
        <div className="flex flex-col gap-6">
          <CardSkeleton lines={5} />
          <CardSkeleton lines={5} />
          <CardSkeleton lines={2} />
        </div>
      </div>
    </div>
  );
}
