import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { InfoPage, InfoSection } from "@/components/store/info-page";
import { getPublicShop } from "@/modules/catalog/catalog.service";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "What personal information the shop collects, why, who sees it, and your choices.",
};

/**
 * What the website actually does with personal data (storefront plan; India's DPDP Act). Written from
 * how the system works; the owner should have it reviewed before launch (docs/operations.md).
 */
export default async function PrivacyPage() {
  await connection();
  const shop = await getPublicShop();
  const contact = shop.email ? (
    <a href={`mailto:${shop.email}`}>{shop.email}</a>
  ) : (
    <Link href="/contact">our contact page</Link>
  );
  return (
    <InfoPage
      title="Privacy policy"
      intro={`This explains what personal information ${shop.name} collects when you use this website, why, who sees it, and the choices you have.`}
      updated="30 November 2026"
    >
      <InfoSection title="Who we are">
        <p>
          {shop.name} runs this website and decides how your information is used. For anything about your information,
          write to {contact}.
        </p>
      </InfoSection>
      <InfoSection title="What we collect">
        <ul>
          <li>
            Your account: your email address (to sign in with a one-time code, or with Google), your name and your phone
            number.
          </li>
          <li>
            Your orders: delivery addresses, the sarees you order, invoices, and whether and how you paid. Card, UPI and
            bank details stay with Razorpay: we never see or store them.
          </li>
          <li>
            Returns: the reason you give and any photos you add. We remove hidden details, such as location, from
            photos.
          </li>
          <li>Messages you send us by email or WhatsApp.</li>
          <li>
            Security details: your internet (IP) address and browser when you sign in or order, to stop misuse, and the
            result of Cloudflare&apos;s check that you are not a bot.
          </li>
          <li>
            One cookie keeps you signed in. We use no advertising or tracking cookies. Your cart is kept in your own
            browser until you order.
          </li>
        </ul>
      </InfoSection>
      <InfoSection title="Why we use it">
        <ul>
          <li>
            To take, pack and deliver your orders, and to send order emails: confirmations, shipping updates and
            invoices.
          </li>
          <li>To handle cancellations, returns and refunds, and to answer your questions.</li>
          <li>To keep the accounts and tax records the law requires.</li>
          <li>To keep the shop and your account safe.</li>
        </ul>
        <p>We do not sell your information, and we do not use it for advertising.</p>
      </InfoSection>
      <InfoSection title="Who we share it with">
        <p>Only what each of them needs to do their part:</p>
        <ul>
          <li>Razorpay, to take online payments and refunds;</li>
          <li>courier companies, with your name, phone and address, to deliver your order;</li>
          <li>our email service, to send you order emails and sign-in codes;</li>
          <li>Cloudflare, which protects the website and runs the bot check;</li>
          <li>Google, only if you choose &ldquo;Sign in with Google&rdquo;;</li>
          <li>government authorities, when the law requires it.</li>
        </ul>
      </InfoSection>
      <InfoSection title="How long we keep it">
        <ul>
          <li>Your account and saved addresses: until you delete your account.</li>
          <li>Orders and invoices: as long as tax law requires (several years), even after you delete your account.</li>
          <li>
            Sign-in codes: deleted as soon as they are used or expire. Security records: only as long as needed to
            protect the shop.
          </li>
        </ul>
      </InfoSection>
      <InfoSection title="Your choices and rights">
        <ul>
          <li>
            See and correct your name, phone and addresses any time under <Link href="/account">My account</Link>.
          </li>
          <li>
            Delete your account from the same page: your details are removed, and only your orders and invoices are
            kept, as the law requires.
          </li>
          <li>Ask us what information we hold about you, or anything else about it, by writing to {contact}.</li>
          <li>If you are unhappy with our answer, you can complain to the Data Protection Board of India.</li>
        </ul>
      </InfoSection>
      <InfoSection title="Keeping it safe">
        <p>
          The website only works over encrypted connections, there are no passwords to steal (you sign in with one-time
          codes), and only the shop owner can see customer details.
        </p>
      </InfoSection>
      <InfoSection title="Children">
        <p>The shop is meant for adults. If you are under 18, please ask a parent or guardian to order for you.</p>
      </InfoSection>
      <InfoSection title="Changes">
        <p>If we change this policy, we update this page and the date at the top.</p>
      </InfoSection>
    </InfoPage>
  );
}
