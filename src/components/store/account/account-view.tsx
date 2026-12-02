"use client";

import { LogOut, MapPin, Pencil, Plus, ShieldAlert, Star, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useCart } from "@/components/store/cart/use-cart";
import { Button } from "@/components/ui/button";
import { ApiError, authPost, getErrorMessage, storeGet, storeSend } from "@/lib/http/store-client";
import { formatShopPhone } from "@/lib/store/format";
import type { MyProfileDto } from "@/modules/customer-accounts/customer-accounts.types";
import type { CustomerAddressDto } from "@/modules/customers/customers.types";

import { AddressForm } from "./address-form";
import { ProfileForm } from "./profile-form";

function Card({ title, icon: Icon, children }: { title: string; icon?: typeof MapPin; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-2xl border bg-card p-5 sm:p-6">
      <h2 className="flex items-center gap-2 font-heading text-2xl font-semibold">
        {Icon ? <Icon className="size-5 text-primary" aria-hidden="true" /> : null}
        {title}
      </h2>
      {children}
    </section>
  );
}

function sortAddresses(list: CustomerAddressDto[]): CustomerAddressDto[] {
  return [...list].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

/** Details, addresses, signing out and deleting the account. */
export function AccountView({
  initialProfile,
  initialAddresses,
}: {
  initialProfile: MyProfileDto;
  initialAddresses: CustomerAddressDto[];
}) {
  const router = useRouter();
  const cart = useCart();
  const [profile, setProfile] = React.useState(initialProfile);
  const [addresses, setAddresses] = React.useState(() => sortAddresses(initialAddresses));
  const [editing, setEditing] = React.useState<string | "new" | null>(null);
  const [deleted, setDeleted] = React.useState(false);

  async function reloadAddresses() {
    try {
      setAddresses(sortAddresses(await storeGet<CustomerAddressDto[]>("/api/customer/addresses")));
    } catch {
      router.refresh();
    }
  }

  async function makeDefault(address: CustomerAddressDto) {
    try {
      await storeSend("PATCH", `/api/customer/addresses/${address.id}`, { isDefault: true });
      await reloadAddresses();
      toast.success("Default address changed.");
    } catch (error) {
      toast.error(getErrorMessage(error));
    }
  }

  async function removeAddress(address: CustomerAddressDto) {
    await storeSend("DELETE", `/api/customer/addresses/${address.id}`);
    await reloadAddresses();
    toast.success("Address removed. Orders keep their own copy.");
  }

  async function signOut(everywhere: boolean) {
    try {
      if (everywhere) {
        await authPost("/revoke-sessions", {});
        // This session ended with the others: signing out now only clears the cookie.
        await authPost("/sign-out", {}).catch(() => undefined);
      } else {
        await authPost("/sign-out", {});
      }
    } catch (error) {
      toast.error(getErrorMessage(error, "You could not be signed out just now. Please try again."));
      return;
    }
    // A shared phone or computer: the next person must not find this customer's cart.
    cart.clear();
    // Refreshing drops every page the router kept from the signed-in visit.
    router.replace("/");
    router.refresh();
  }

  async function deleteAccount() {
    try {
      await storeSend("POST", "/api/customer/me/delete", { confirm: true });
    } catch (error) {
      const reason =
        error instanceof ApiError && typeof (error.details as { reason?: unknown } | undefined)?.reason === "string"
          ? (error.details as { reason: string }).reason
          : null;
      if (reason === "SIGN_IN_AGAIN") {
        router.push("/sign-in?next=%2Faccount&reason=delete");
        return;
      }
      throw error;
    }
    cart.clear();
    setDeleted(true);
  }

  if (deleted) {
    return (
      <div role="status" className="flex flex-col items-center gap-4 rounded-3xl border px-6 py-16 text-center">
        <p className="font-heading text-3xl text-store-ink">Your account has been deleted</p>
        <p className="max-w-md text-sm text-muted-foreground">
          Your details and saved addresses are gone. Your past orders are kept only as tax law requires. Thank you for
          shopping with us.
        </p>
        <Button
          size="lg"
          className="h-12 px-7 text-sm tracking-[0.04em]"
          onClick={() => {
            router.replace("/");
            router.refresh();
          }}
        >
          Go to the home page
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <Card title="Your details">
        <ProfileForm
          profile={profile}
          onSaved={setProfile}
          submitLabel={profile.profileComplete ? "Save changes" : "Save"}
        />
      </Card>

      <Card title="Addresses" icon={MapPin}>
        {!profile.profileComplete ? (
          <p className="text-sm text-muted-foreground">Save your name and mobile number first.</p>
        ) : (
          <>
            {addresses.length === 0 && editing !== "new" ? (
              <p className="text-sm text-muted-foreground">No saved addresses yet.</p>
            ) : null}
            <ul className="flex flex-col gap-3">
              {addresses.map((address) =>
                editing === address.id ? (
                  <li key={address.id} className="rounded-xl border p-4">
                    <AddressForm
                      address={address}
                      fallback={{ name: profile.name, phone: profile.phone }}
                      showDefault
                      onSaved={() => {
                        setEditing(null);
                        void reloadAddresses();
                        toast.success("Address saved.");
                      }}
                      onCancel={() => setEditing(null)}
                    />
                  </li>
                ) : (
                  <li
                    key={address.id}
                    className="flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="flex flex-col gap-0.5 text-sm">
                      <p className="flex flex-wrap items-center gap-2 font-medium">
                        {address.name}
                        {address.label ? (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-normal">{address.label}</span>
                        ) : null}
                        {address.isDefault ? (
                          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs font-normal text-primary">
                            Default
                          </span>
                        ) : null}
                      </p>
                      <p className="text-muted-foreground">
                        {[address.line1, address.line2, address.landmark].filter(Boolean).join(", ")}, {address.city},{" "}
                        {address.state} {address.pincode}
                      </p>
                      <p className="text-muted-foreground">{formatShopPhone(address.phone)}</p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-1">
                      {!address.isDefault ? (
                        <Button variant="ghost" size="sm" onClick={() => void makeDefault(address)}>
                          <Star aria-hidden="true" />
                          Make default
                        </Button>
                      ) : null}
                      <Button variant="ghost" size="sm" onClick={() => setEditing(address.id)}>
                        <Pencil aria-hidden="true" />
                        Edit
                      </Button>
                      <ConfirmDialog
                        contentClassName="store-root"
                        trigger={
                          <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive">
                            <Trash2 aria-hidden="true" />
                            Remove
                          </Button>
                        }
                        title="Remove this address?"
                        description="Orders already sent there keep their own copy."
                        confirmLabel="Remove"
                        destructive
                        onConfirm={() => removeAddress(address)}
                      />
                    </div>
                  </li>
                ),
              )}
            </ul>
            {editing === "new" ? (
              <div className="rounded-xl border p-4">
                <AddressForm
                  fallback={{ name: profile.name, phone: profile.phone }}
                  showDefault={addresses.length > 0}
                  onSaved={() => {
                    setEditing(null);
                    void reloadAddresses();
                    toast.success("Address added.");
                  }}
                  onCancel={() => setEditing(null)}
                />
              </div>
            ) : (
              <Button variant="outline" className="w-fit bg-transparent" onClick={() => setEditing("new")}>
                <Plus aria-hidden="true" />
                Add an address
              </Button>
            )}
          </>
        )}
      </Card>

      <Card title="Signing out" icon={LogOut}>
        <p className="text-sm text-muted-foreground">Signed in as {profile.email}.</p>
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" className="bg-transparent" onClick={() => void signOut(false)}>
            Sign out
          </Button>
          <Button variant="outline" className="bg-transparent" onClick={() => void signOut(true)}>
            Sign out on every device
          </Button>
        </div>
      </Card>

      <Card title="Delete my account" icon={ShieldAlert}>
        <p className="text-sm text-muted-foreground">
          Your name, phone, email, saved addresses and return photos are deleted. Past orders and invoices are kept only
          as tax law requires. You need no open orders, and you may be asked to sign in again first.
        </p>
        <ConfirmDialog
          contentClassName="store-root"
          trigger={
            <Button variant="outline" className="w-fit bg-transparent text-destructive hover:text-destructive">
              Delete my account
            </Button>
          }
          title="Delete your account?"
          description="This cannot be undone. Your details and saved addresses are deleted; past orders are kept only as tax law requires."
          confirmLabel="Delete my account"
          destructive
          onConfirm={deleteAccount}
        />
      </Card>
    </div>
  );
}
