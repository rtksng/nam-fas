import { CardSkeleton, PageHeaderSkeleton } from "@/components/shared/skeletons";
import { Skeleton } from "@/components/ui/skeleton";

/** Shown while a product page loads. */
export default function ProductLoading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <PageHeaderSkeleton />
      <CardSkeleton lines={2} />
      <Skeleton className="h-8 w-64" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <CardSkeleton lines={6} />
        <CardSkeleton lines={3} />
      </div>
    </div>
  );
}
