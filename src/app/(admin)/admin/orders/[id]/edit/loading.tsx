import { PageHeaderSkeleton } from "@/components/shared/skeletons";

import { OrderFormSkeleton } from "../../_components/order-form-skeleton";

/** Shown while the edit-order page loads. */
export default function EditOrderLoading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <PageHeaderSkeleton actions={false} />
      <OrderFormSkeleton />
    </div>
  );
}
