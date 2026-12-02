import Link from "next/link";

import { cn } from "@/lib/utils";

/** The account area's two sections. */
export function AccountNav({ current }: { current: "orders" | "account" }) {
  const links = [
    { key: "orders", href: "/account/orders", label: "My orders" },
    { key: "account", href: "/account", label: "Details and addresses" },
  ] as const;
  return (
    <nav aria-label="My account" className="flex gap-1 border-b">
      {links.map((link) => (
        <Link
          key={link.key}
          href={link.href}
          aria-current={current === link.key ? "page" : undefined}
          className={cn(
            "-mb-px border-b-2 px-3 py-2.5 text-sm font-medium transition-colors",
            current === link.key
              ? "border-primary text-primary"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
