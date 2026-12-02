import type { Metadata } from "next";
import { connection } from "next/server";

import { CartView } from "@/components/store/cart/cart-view";
import { PageContainer } from "@/components/store/section-heading";
import { getPublicShop } from "@/modules/catalog/catalog.service";

export const metadata: Metadata = { title: "Your cart", robots: { index: false, follow: false } };

/** The cart (kept in the browser, so it works before signing in). */
export default async function CartPage() {
  await connection();
  const shop = await getPublicShop();
  return (
    <PageContainer className="flex flex-col gap-8 py-10">
      <h1 className="text-4xl sm:text-5xl">Your cart</h1>
      <CartView freeFrom={shop.delivery.freeFrom} />
    </PageContainer>
  );
}
