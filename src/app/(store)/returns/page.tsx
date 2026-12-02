import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { InfoPage, InfoSection } from "@/components/store/info-page";
import { getPublicShop } from "@/modules/catalog/catalog.service";

export const metadata: Metadata = {
  title: "Cancellations and returns",
  description: "How to cancel an order, ask for a return, and get your money back.",
};

/** Cancelling, returning and refunds, from the shop rules. */
export default async function ReturnsPage() {
  await connection();
  const shop = await getPublicShop();
  const days = shop.returns.windowDays;
  return (
    <InfoPage
      title="Cancellations and returns"
      intro="Changed your mind, or something is not right? Here is how we put it right."
    >
      <InfoSection title="Cancelling an order">
        <ul>
          <li>
            You can cancel a website order from <Link href="/account/orders">My orders</Link> until we pack it.
          </li>
          <li>If you paid online, the full amount goes back to the way you paid, by itself.</li>
          <li>Once an order is packed it can no longer be cancelled online: contact us and we will help.</li>
        </ul>
      </InfoSection>
      <InfoSection title="Returns">
        {days > 0 ? (
          <>
            <p>
              You can ask for a return within {days} {days === 1 ? "day" : "days"} of delivery, from the order under{" "}
              <Link href="/account/orders">My orders</Link>. Choose the sarees, tell us why, and add photos if something
              is damaged or different from what you ordered.
            </p>
            <ul>
              <li>We reply by email. If we accept, we arrange the pickup or tell you where to send the parcel.</li>
              <li>
                Sarees must be unused and unwashed, in their original condition, with their tags and blouse piece.
              </li>
              <li>Once the parcel reaches us and has been checked, we refund you.</li>
            </ul>
          </>
        ) : (
          <p>
            We do not take returns at the moment. If something arrived damaged or is not what you ordered,{" "}
            <Link href="/contact">contact us</Link> straight away.
          </p>
        )}
      </InfoSection>
      <InfoSection title="Refunds">
        <ul>
          <li>
            Paid online: the money goes back to the card, UPI account or bank you paid with, usually within 5–7 working
            days, depending on your bank.
          </li>
          <li>Paid in cash on delivery: we contact you for UPI or bank details and send the money there.</li>
          <li>We email you when a refund is on its way.</li>
        </ul>
      </InfoSection>
    </InfoPage>
  );
}
