"use client";

import { Banknote, CreditCard, Lock, MapPin, Plus, UserRound } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";

import { AddressForm } from "@/components/store/account/address-form";
import { ProfileForm } from "@/components/store/account/profile-form";
import { OrderTotals } from "@/components/store/cart/order-totals";
import { useCart } from "@/components/store/cart/use-cart";
import { useCartQuote } from "@/components/store/cart/use-cart-quote";
import { payWithRazorpay } from "@/components/store/razorpay";
import { StoreImage } from "@/components/store/store-image";
import { Turnstile, type TurnstileHandle } from "@/components/store/turnstile";
import { useHydrated } from "@/components/store/use-hydrated";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { isApiError } from "@/lib/http/client";
import { getErrorMessage, needsSignIn, signInHref, storeSend } from "@/lib/http/store-client";
import { formatPrice, formatShopPhone } from "@/lib/store/format";
import { cn } from "@/lib/utils";
import type { PublicShopDto } from "@/modules/catalog/catalog.types";
import { nothingWasOrdered } from "@/modules/checkout/checkout.rules";
import { CUSTOMER_NOTES_MAX } from "@/modules/checkout/checkout.schemas";
import type { PlacedOrderDto } from "@/modules/checkout/checkout.types";
import type { MyProfileDto } from "@/modules/customer-accounts/customer-accounts.types";
import type { CustomerAddressDto } from "@/modules/customers/customers.types";

function Step({
  number,
  title,
  icon: Icon,
  children,
}: {
  number: number;
  title: string;
  icon: typeof MapPin;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4 rounded-2xl border bg-card p-5 sm:p-6" aria-labelledby={`step-${number}`}>
      <h2 id={`step-${number}`} className="flex items-center gap-3 text-2xl">
        <span className="flex size-8 items-center justify-center text-store-brass-ink">
          <Icon className="size-4" aria-hidden="true" />
        </span>
        <span>
          <span className="sr-only">Step {number}: </span>
          {title}
        </span>
      </h2>
      {children}
    </section>
  );
}

function addressLines(address: CustomerAddressDto): string {
  return [address.line1, address.line2, address.landmark, `${address.city}, ${address.state} ${address.pincode}`]
    .filter(Boolean)
    .join(", ");
}

/** Checkout: the customer's details, the delivery address, how to pay, then the order (and Razorpay). */
export function CheckoutView({
  initialProfile,
  initialAddresses,
  shop,
  turnstileSiteKey,
}: {
  initialProfile: MyProfileDto;
  initialAddresses: CustomerAddressDto[];
  shop: PublicShopDto;
  turnstileSiteKey: string | null;
}) {
  const router = useRouter();
  const cart = useCart();
  const hydrated = useHydrated();
  const [profile, setProfile] = React.useState(initialProfile);
  const [addresses, setAddresses] = React.useState(initialAddresses);
  const [addressId, setAddressId] = React.useState<string | null>(
    (initialAddresses.find((address) => address.isDefault) ?? initialAddresses[0])?.id ?? null,
  );
  const [addingAddress, setAddingAddress] = React.useState(initialAddresses.length === 0);
  const [paymentMode, setPaymentMode] = React.useState<"PREPAID" | "COD">("PREPAID");
  const [notes, setNotes] = React.useState("");
  const [token, setToken] = React.useState<string | null>(null);
  const [placing, setPlacing] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const turnstile = React.useRef<TurnstileHandle>(null);
  const attempt = React.useRef<{ key: string; body: string } | null>(null);
  const quote = useCartQuote(cart.lines, paymentMode);
  const data = quote.data;
  const codAvailable = data?.cod.available ?? shop.cod.enabled;
  // Every website order holds stock: the bot check comes before each one.
  const needsCheck = turnstileSiteKey !== null;

  if (!hydrated) return <Skeleton className="h-96 w-full rounded-2xl" />;
  if (cart.lines.length === 0 && !placing) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-3xl border border-dashed px-6 py-16 text-center">
        <p className="font-heading text-3xl text-store-ink">Your cart is empty</p>
        <Button asChild size="lg" className="h-12 px-7 text-sm tracking-[0.04em]">
          <Link href="/sarees">Browse sarees</Link>
        </Button>
      </div>
    );
  }

  const ready =
    profile.profileComplete && addressId !== null && !addingAddress && Boolean(data?.canCheckout) && !quote.isFetching;

  async function placeOrder() {
    setProblem(null);
    if (!ready || !addressId) return;
    if (needsCheck && !token) {
      setProblem("Please complete the safety check above the button first.");
      return;
    }
    const body = { items: cart.lines, addressId, paymentMode, customerNotes: notes.trim() || undefined };
    const serialized = JSON.stringify(body);
    // The same order asked for again (a lost answer, a double click) reuses its key: one order, never two.
    if (!attempt.current || attempt.current.body !== serialized)
      attempt.current = { key: crypto.randomUUID(), body: serialized };
    setPlacing(true);
    let placed: PlacedOrderDto;
    try {
      placed = await storeSend<PlacedOrderDto>("POST", "/api/customer/orders", body, {
        idempotencyKey: attempt.current.key,
        captchaToken: token,
      });
    } catch (error) {
      if (needsSignIn(error)) {
        router.push(signInHref("/checkout"));
        return;
      }
      // Nothing was ordered, for certain: the next try is a new request (under this key the same answer
      // would come back). Anything else keeps the key, so a retry finds an order placed meanwhile.
      if (isApiError(error) && nothingWasOrdered(error.details)) attempt.current = null;
      setProblem(getErrorMessage(error));
      setPlacing(false);
      turnstile.current?.reset();
      void quote.refetch();
      return;
    }
    cart.clear();
    const orderPage = `/account/orders/${placed.order.id}`;
    if (!placed.payment) {
      router.push(`${orderPage}?placed=1`);
      return;
    }
    try {
      const paid = await payWithRazorpay(placed.payment, (message) => toast.error(message));
      if (!paid) {
        router.push(`${orderPage}?pay=1`);
        return;
      }
      await storeSend("POST", `/api/customer/orders/${placed.order.id}/pay/verify`, {
        razorpayOrderId: paid.razorpay_order_id,
        razorpayPaymentId: paid.razorpay_payment_id,
        razorpaySignature: paid.razorpay_signature,
      });
      router.push(`${orderPage}?placed=1`);
    } catch (error) {
      toast.error(
        getErrorMessage(error, "The payment could not be confirmed here. Your order page shows where it stands."),
      );
      router.push(`${orderPage}?pay=1`);
    }
  }

  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_24rem]">
      <div className="flex flex-col gap-6">
        <Step number={1} title="Your details" icon={UserRound}>
          {profile.profileComplete ? (
            <p className="text-sm">
              <span className="font-medium">{profile.name}</span>
              <span className="text-muted-foreground">
                {" "}
                · {profile.phone ? formatShopPhone(profile.phone) : ""} · {profile.email}
              </span>
              <Link
                href="/account"
                className="ml-2 text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
              >
                Change
              </Link>
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">Tell us who is ordering (once).</p>
              <ProfileForm profile={profile} submitLabel="Continue" onSaved={setProfile} />
            </>
          )}
        </Step>

        <Step number={2} title="Delivery address" icon={MapPin}>
          {!profile.profileComplete ? (
            <p className="text-sm text-muted-foreground">Fill in your details first.</p>
          ) : (
            <>
              {addresses.length > 0 ? (
                <fieldset className="flex flex-col gap-3">
                  <legend className="sr-only">Choose a delivery address</legend>
                  {addresses.map((address) => (
                    <label
                      key={address.id}
                      className={cn(
                        "flex cursor-pointer gap-3 rounded-xl border p-4 transition-colors",
                        address.id === addressId && !addingAddress
                          ? "border-primary bg-primary/5 ring-1 ring-primary"
                          : "hover:border-foreground/30",
                      )}
                    >
                      <input
                        type="radio"
                        name="address"
                        className="mt-1 size-4 accent-primary"
                        checked={address.id === addressId && !addingAddress}
                        onChange={() => {
                          setAddressId(address.id);
                          setAddingAddress(false);
                        }}
                      />
                      <span className="flex flex-col gap-0.5 text-sm">
                        <span className="font-medium">
                          {address.name}
                          {address.label ? (
                            <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-xs font-normal">
                              {address.label}
                            </span>
                          ) : null}
                        </span>
                        <span className="text-muted-foreground">{addressLines(address)}</span>
                        <span className="text-muted-foreground">{formatShopPhone(address.phone)}</span>
                      </span>
                    </label>
                  ))}
                </fieldset>
              ) : null}
              {addingAddress ? (
                <AddressForm
                  fallback={{ name: profile.name, phone: profile.phone }}
                  submitLabel="Deliver here"
                  onSaved={(saved) => {
                    setAddresses((current) => [...current, saved]);
                    setAddressId(saved.id);
                    setAddingAddress(false);
                  }}
                  onCancel={addresses.length > 0 ? () => setAddingAddress(false) : undefined}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingAddress(true)}
                  className="inline-flex w-fit items-center gap-2 text-sm font-medium text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary"
                >
                  <Plus className="size-4" aria-hidden="true" />
                  Add a new address
                </button>
              )}
            </>
          )}
        </Step>

        <Step number={3} title="Payment" icon={CreditCard}>
          <fieldset className="flex flex-col gap-3">
            <legend className="sr-only">Choose how to pay</legend>
            <label
              className={cn(
                "flex cursor-pointer gap-3 rounded-xl border p-4",
                paymentMode === "PREPAID"
                  ? "border-primary bg-primary/5 ring-1 ring-primary"
                  : "hover:border-foreground/30",
              )}
            >
              <input
                type="radio"
                name="payment"
                className="mt-1 size-4 accent-primary"
                checked={paymentMode === "PREPAID"}
                onChange={() => setPaymentMode("PREPAID")}
              />
              <span className="flex flex-col gap-0.5 text-sm">
                <span className="flex items-center gap-2 font-medium">
                  <CreditCard className="size-4 text-primary" aria-hidden="true" />
                  Pay online
                </span>
                <span className="text-muted-foreground">
                  UPI, cards, net banking or wallets, securely through Razorpay.
                </span>
              </span>
            </label>
            <label
              className={cn(
                "flex gap-3 rounded-xl border p-4",
                !codAvailable ? "cursor-not-allowed opacity-60" : "cursor-pointer",
                paymentMode === "COD"
                  ? "border-primary bg-primary/5 ring-1 ring-primary"
                  : codAvailable && "hover:border-foreground/30",
              )}
            >
              <input
                type="radio"
                name="payment"
                className="mt-1 size-4 accent-primary"
                checked={paymentMode === "COD"}
                disabled={!codAvailable}
                onChange={() => setPaymentMode("COD")}
              />
              <span className="flex flex-col gap-0.5 text-sm">
                <span className="flex items-center gap-2 font-medium">
                  <Banknote className="size-4 text-primary" aria-hidden="true" />
                  Cash on delivery
                  {shop.cod.fee > 0 ? (
                    <span className="font-normal text-muted-foreground">(+{formatPrice(shop.cod.fee)})</span>
                  ) : null}
                </span>
                <span className="text-muted-foreground">
                  {codAvailable
                    ? "Pay the courier when your parcel arrives. We may call to confirm the order first."
                    : (data?.cod.reason ?? "Not available for this order.")}
                </span>
              </span>
            </label>
          </fieldset>
        </Step>
      </div>

      <aside
        aria-label="Your order"
        className="flex h-fit flex-col gap-5 rounded-2xl border bg-card p-5 lg:sticky lg:top-28"
      >
        <h2 className="text-2xl">Your order</h2>
        {data ? (
          <ul className="flex flex-col gap-3">
            {data.lines.map((line) => (
              <li key={line.variantId} className="flex gap-3">
                <div className="relative aspect-[3/4] w-14 shrink-0 overflow-hidden rounded-md bg-store-cream">
                  {line.thumbnailUrl ? <StoreImage src={line.thumbnailUrl} alt="" sizes="56px" /> : null}
                </div>
                <div className="flex min-w-0 flex-1 flex-col text-sm">
                  <span className="font-medium">{line.productName ?? "No longer available"}</span>
                  <span className="text-muted-foreground">
                    {line.variantName ? `${line.variantName} · ` : ""}× {line.quantity}
                  </span>
                  {line.message ? <span className="text-destructive">{line.message}</span> : null}
                </div>
                <span className="text-sm font-medium tabular-nums">
                  {line.problem ? "—" : formatPrice(line.lineTotal)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <Skeleton className="h-24 w-full" />
        )}
        {data ? <OrderTotals totals={data.totals} freeFrom={shop.delivery.freeFrom} /> : null}
        {data && data.lines.some((line) => line.problem) ? (
          <p className="text-sm text-destructive">
            Some items cannot be ordered as they are.{" "}
            <Link href="/cart" className="underline">
              Change them in your cart
            </Link>
            .
          </p>
        ) : null}
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Note for the shop (optional)
          <textarea
            value={notes}
            maxLength={CUSTOMER_NOTES_MAX}
            onChange={(event) => setNotes(event.target.value)}
            rows={2}
            placeholder="For example: gift wrap, please."
            className="rounded-lg border border-input bg-background px-3 py-2 text-sm font-normal outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        </label>
        {needsCheck ? <Turnstile ref={turnstile} siteKey={turnstileSiteKey} action="order" onToken={setToken} /> : null}
        {problem ? (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {problem}
          </p>
        ) : null}
        <Button
          size="lg"
          className="h-12 text-sm tracking-[0.04em]"
          disabled={!ready || placing}
          onClick={() => void placeOrder()}
        >
          <Lock aria-hidden="true" />
          {placing
            ? "Placing your order…"
            : paymentMode === "COD"
              ? "Place order"
              : data
                ? `Pay ${formatPrice(data.totals.total)}`
                : "Pay"}
        </Button>
        {!profile.profileComplete || addressId === null || addingAddress ? (
          <p className="text-center text-xs text-muted-foreground">
            Fill in your details and choose an address to continue.
          </p>
        ) : (
          <p className="text-center text-xs text-muted-foreground">
            By placing the order you agree to our{" "}
            <Link href="/terms" className="underline">
              terms of sale
            </Link>
            .
          </p>
        )}
      </aside>
    </div>
  );
}
