import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { InfoPage, InfoSection } from "@/components/store/info-page";
import { formatPrice } from "@/lib/store/format";
import { getPublicShop } from "@/modules/catalog/catalog.service";

export const metadata: Metadata = {
  title: "Delivery and cash on delivery",
  description: "Where we deliver, what delivery costs, and how cash on delivery works.",
};

/** Delivery charges, cash on delivery and tracking, from the shop rules. */
export default async function ShippingPage() {
  await connection();
  const shop = await getPublicShop();
  return (
    <InfoPage
      title="Delivery and cash on delivery"
      intro="We deliver across India. Here is what it costs and how it works."
    >
      <InfoSection title="Delivery charges">
        <ul>
          <li>
            {shop.delivery.charge > 0
              ? `Delivery costs ${formatPrice(shop.delivery.charge)} an order.`
              : "Delivery is free."}
          </li>
          {shop.delivery.freeFrom !== null ? (
            <li>Orders whose sarees come to {formatPrice(shop.delivery.freeFrom)} or more are delivered free.</li>
          ) : null}
          <li>You see the exact delivery charge in your cart and at checkout, before you pay.</li>
        </ul>
      </InfoSection>
      <InfoSection title="When your order ships">
        <p>
          We pack every order by hand. As soon as it is with the courier, we email you the tracking number, and you can
          follow it any time under <Link href="/account/orders">My orders</Link>.
        </p>
      </InfoSection>
      <InfoSection title="Paying online">
        <p>
          Pay by UPI, card, net banking or wallet through Razorpay. Your order is confirmed the moment the payment goes
          through. We never see or store your card details.
        </p>
        <p>
          If you close the payment window, your order waits for a short while with its sarees set aside: pay from{" "}
          <Link href="/account/orders">My orders</Link> before then. After that the order is cancelled and nothing is
          charged.
        </p>
      </InfoSection>
      <InfoSection title="Cash on delivery">
        {shop.cod.enabled ? (
          <ul>
            <li>Available on orders up to {formatPrice(shop.cod.maxOrderTotal)}.</li>
            {shop.cod.fee > 0 ? (
              <li>A cash on delivery fee of {formatPrice(shop.cod.fee)} is added to the order.</li>
            ) : null}
            <li>We may call you to confirm a cash on delivery order before we pack it.</li>
            <li>Please keep the exact amount ready: couriers may not carry change.</li>
          </ul>
        ) : (
          <p>Cash on delivery is not available at the moment. Please pay online.</p>
        )}
      </InfoSection>
      <InfoSection title="Questions">
        <p>
          Something not right with a delivery? <Link href="/contact">Contact us</Link> with your order number and we
          will sort it out.
        </p>
      </InfoSection>
    </InfoPage>
  );
}
