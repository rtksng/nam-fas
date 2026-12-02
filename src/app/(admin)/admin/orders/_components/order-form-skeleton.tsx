import { CardSkeleton } from "@/components/shared/skeletons";

/** Placeholder for the order form while its data loads (also used by the route loading files). */
export function OrderFormSkeleton() {
  return (
    <div
      className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] xl:grid-cols-[minmax(0,1fr)_24rem]"
      aria-busy="true"
    >
      <div className="flex min-w-0 flex-col gap-6">
        <CardSkeleton lines={2} />
        <CardSkeleton lines={4} />
        <CardSkeleton lines={6} />
      </div>
      <CardSkeleton lines={7} />
    </div>
  );
}
