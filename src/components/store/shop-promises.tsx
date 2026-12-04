import { formatPrice } from "@/lib/store/format";
import type { PublicShopDto } from "@/modules/catalog/catalog.types";

/** The shop's promises from its rules (delivery, cash on delivery, returns, safe payment), as short lines. */
export function shopPromiseLines(shop: PublicShopDto): { title: string; text: string }[] {
  return [
    {
      title:
        shop.delivery.charge === 0
          ? "Free delivery"
          : shop.delivery.freeFrom !== null
            ? `Free delivery over ${formatPrice(shop.delivery.freeFrom)}`
            : "Delivered across India",
      text:
        shop.delivery.charge > 0
          ? `${formatPrice(shop.delivery.charge)} on smaller orders, packed by hand.`
          : "Packed by hand and sent to your door.",
    },
    shop.cod.enabled
      ? { title: "Pay on delivery", text: `Cash on delivery for orders up to ${formatPrice(shop.cod.maxOrderTotal)}.` }
      : null,
    shop.returns.windowDays > 0
      ? {
          title: `${shop.returns.windowDays}-day returns`,
          text: "Ask for a return from your account, no forms to post.",
        }
      : null,
    { title: "Secure payment", text: "UPI, cards and net banking through Razorpay." },
  ].filter((item) => item !== null);
}
