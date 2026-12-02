import { PageHeaderSkeleton } from "@/components/shared/skeletons";

import { OrderFormSkeleton } from "../_components/order-form-skeleton";

/** Shown while the create-order page loads. */
export default function NewOrderLoading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <PageHeaderSkeleton actions={false} />
      <OrderFormSkeleton />
    </div>
  );
}
