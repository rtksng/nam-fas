import { formatAddressLines } from "@/lib/validation/address";
import type { AddressSnapshot } from "@/modules/orders/orders.types";

/** A postal address with recipient name and phone. */
export function AddressBlock({ address }: { address: AddressSnapshot }) {
  const lines = formatAddressLines(address);
  return (
    <address className="flex flex-col text-sm leading-relaxed not-italic">
      {address.name ? <span className="font-medium text-foreground">{address.name}</span> : null}
      {lines.map((line, index) => (
        <span key={`${index}-${line}`} className="break-words text-foreground">
          {line}
        </span>
      ))}
      {address.phone ? (
        <a
          href={`tel:${address.phone}`}
          className="w-fit text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          {address.phone}
        </a>
      ) : null}
    </address>
  );
}
