import { Mail, MessageCircle, Phone } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";

import { InfoPage, InfoSection } from "@/components/store/info-page";
import { formatShopPhone, whatsappHref } from "@/lib/store/format";
import { getPublicShop } from "@/modules/catalog/catalog.service";

export const metadata: Metadata = {
  title: "Contact us",
  description: "Reach the shop by WhatsApp, phone or email.",
};

export default async function ContactPage() {
  await connection();
  const shop = await getPublicShop();
  const ways = [
    shop.whatsapp
      ? {
          icon: MessageCircle,
          label: "WhatsApp",
          value: formatShopPhone(shop.whatsapp),
          href: whatsappHref(shop.whatsapp),
          external: true,
        }
      : null,
    shop.phone
      ? { icon: Phone, label: "Phone", value: formatShopPhone(shop.phone), href: `tel:${shop.phone}`, external: false }
      : null,
    shop.email
      ? { icon: Mail, label: "Email", value: shop.email, href: `mailto:${shop.email}`, external: false }
      : null,
  ].filter((way) => way !== null);
  return (
    <InfoPage title="Contact us" intro={`Questions about a saree or an order? ${shop.name} is happy to help.`}>
      {ways.length > 0 ? (
        <ul className="grid gap-4 sm:grid-cols-2">
          {ways.map((way) => (
            <li key={way.label}>
              <a
                href={way.href}
                {...(way.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                className="flex items-center gap-4 rounded-2xl border bg-card p-5 transition-colors hover:bg-accent"
              >
                <span className="flex size-8 shrink-0 items-center justify-center text-store-brass-ink">
                  <way.icon className="size-5" aria-hidden="true" />
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm text-muted-foreground">{way.label}</span>
                  <span className="font-medium [overflow-wrap:anywhere]">{way.value}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">Contact details will be added here soon.</p>
      )}
      <InfoSection title="About an order">
        <p>
          Please mention your order number (it starts with ORD-). You can see all your orders, with their tracking,
          under <Link href="/account/orders">My orders</Link>.
        </p>
      </InfoSection>
    </InfoPage>
  );
}
