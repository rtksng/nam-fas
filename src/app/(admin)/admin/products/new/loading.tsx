import { CardSkeleton, PageHeaderSkeleton } from "@/components/shared/skeletons";

/** Shown while the "Add product" page loads. */
export default function NewProductLoading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <PageHeaderSkeleton actions={false} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex flex-col gap-6">
          <CardSkeleton lines={6} />
          <CardSkeleton lines={4} />
        </div>
        <CardSkeleton lines={3} />
      </div>
    </div>
  );
}
