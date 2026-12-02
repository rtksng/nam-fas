import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { InfoPage, InfoSection } from "@/components/store/info-page";
import { getPublicShop } from "@/modules/catalog/catalog.service";

export const metadata: Metadata = {
  title: "Terms of sale",
  description: "The terms for buying sarees on this website.",
};

/** The terms of buying on the website. The owner should have them reviewed before launch. */
export default async function TermsPage() {
  await connection();
  const shop = await getPublicShop();
  return (
    <InfoPage
      title="Terms of sale"
      intro={`These terms apply when you buy from ${shop.name} on this website.`}
      updated="30 November 2026"
    >
      <InfoSection title="Your account">
        <p>
          You sign in with a one-time code sent to your email, or with Google. Keep your email account safe: anyone who
          can read it can sign in as you. You need an account to order, so that you can follow, cancel and return your
          orders.
        </p>
      </InfoSection>
      <InfoSection title="Prices and sarees">
        <ul>
          <li>
            Prices are in Indian rupees and include GST. Delivery and any cash on delivery fee are shown before you pay.
          </li>
          <li>
            We photograph every saree carefully, but colours can look a little different on screens, and handwoven
            sarees can have small irregularities that are part of their character.
          </li>
          <li>
            If we ever show a clearly wrong price, we will contact you before sending the order, and refund you if you
            prefer.
          </li>
        </ul>
      </InfoSection>
      <InfoSection title="Your order">
        <ul>
          <li>
            Your order is confirmed when you receive our confirmation email: for online payment once the payment
            succeeds, for cash on delivery straight away (we may call you to confirm it before packing).
          </li>
          <li>
            If a saree turns out to be unavailable, or an order looks like misuse, we may cancel it; anything you paid
            is refunded in full.
          </li>
        </ul>
      </InfoSection>
      <InfoSection title="Payment, delivery and returns">
        <p>
          Pay online through Razorpay, or in cash on delivery where it is offered. Delivery is explained on{" "}
          <Link href="/shipping">Delivery and cash on delivery</Link>, and cancelling and returning on{" "}
          <Link href="/returns">Cancellations and returns</Link>.
        </p>
      </InfoSection>
      <InfoSection title="Our responsibility">
        <p>
          We are responsible for sending you what you ordered, as described. Nothing in these terms takes away your
          rights under Indian consumer law.
        </p>
      </InfoSection>
      <InfoSection title="Disagreements">
        <p>
          These terms follow the law of India. If something goes wrong, please <Link href="/contact">contact us</Link>{" "}
          first: we will do our best to put it right.
        </p>
      </InfoSection>
    </InfoPage>
  );
}
