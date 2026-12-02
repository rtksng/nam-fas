import type { Metadata } from "next";
import { connection } from "next/server";

import { CheckoutView } from "@/components/store/checkout/checkout-view";
import { PageContainer } from "@/components/store/section-heading";
import { requireCustomerPage, storeSignInOptions } from "@/lib/store/customer-page";
import { getPublicShop } from "@/modules/catalog/catalog.service";
import { getMyProfile, listMyAddresses } from "@/modules/customer-accounts/customer-accounts.service";

export const metadata: Metadata = { title: "Checkout", robots: { index: false, follow: false } };

/** Checkout (signed-in customers: the cart itself lives in the browser). */
export default async function CheckoutPage() {
  await connection();
  const customer = await requireCustomerPage("/checkout");
  const [profile, addresses, shop] = await Promise.all([
    getMyProfile(customer),
    listMyAddresses(customer),
    getPublicShop(),
  ]);
  return (
    <PageContainer className="flex flex-col gap-8 py-10">
      <h1 className="text-4xl sm:text-5xl">Checkout</h1>
      <CheckoutView
        initialProfile={profile}
        initialAddresses={addresses}
        shop={shop}
        turnstileSiteKey={storeSignInOptions().turnstileSiteKey}
      />
    </PageContainer>
  );
}
