"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { MapPin, Pencil, Plus, Star, Trash } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { EmptyState } from "@/components/shared/empty-state";
import { SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { apiSend, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { formatAddressLines } from "@/lib/validation/address";
import { formatPhone } from "@/lib/validation/phone";
import type {
  CustomerAddressDto,
  CustomerDetailDto,
  DeletedCustomerAddressDto,
} from "@/modules/customers/customers.types";

import { AddressDialog } from "./address-dialog";

type DialogState = { open: boolean; address: CustomerAddressDto | null };

/** The customer's address book: default badge, add / edit / delete / set as default. */
export function CustomerAddresses({ customer }: { customer: CustomerDetailDto }) {
  const queryClient = useQueryClient();
  const [dialog, setDialog] = React.useState<DialogState>({ open: false, address: null });
  const [deleteState, setDeleteState] = React.useState<DialogState>({ open: false, address: null });
  const basePath = `/customers/${encodeURIComponent(customer.id)}/addresses`;
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.customers.detail(customer.id) });

  const setDefault = useMutation({
    mutationFn: (address: CustomerAddressDto) =>
      apiSend<CustomerAddressDto>("PATCH", `${basePath}/${encodeURIComponent(address.id)}`, { isDefault: true }),
    onSuccess: async () => {
      toast.success("Default address changed");
      await refresh();
    },
    onError: (error) => toast.error(getErrorMessage(error)),
  });

  async function deleteAddress(address: CustomerAddressDto) {
    const result = await apiSend<DeletedCustomerAddressDto>("DELETE", `${basePath}/${encodeURIComponent(address.id)}`);
    toast.success("Address deleted", {
      description:
        address.isDefault && result.defaultAddressId ? "Another saved address is now the default." : undefined,
    });
    await refresh();
  }

  const target = deleteState.address;
  const others = customer.addresses.length - 1;

  return (
    <>
      <SectionCard
        title="Addresses"
        actions={
          <Button size="sm" variant="outline" onClick={() => setDialog({ open: true, address: null })}>
            <Plus aria-hidden="true" />
            Add address
          </Button>
        }
      >
        {customer.addresses.length === 0 ? (
          <EmptyState
            bordered={false}
            icon={MapPin}
            title="No saved addresses"
            description="Add a delivery address to pick it quickly when you create an order."
            className="py-6"
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {customer.addresses.map((address) => (
              <AddressCard
                key={address.id}
                address={address}
                onEdit={() => setDialog({ open: true, address })}
                onDelete={() => setDeleteState({ open: true, address })}
                onSetDefault={() => setDefault.mutate(address)}
                settingDefault={setDefault.isPending && setDefault.variables?.id === address.id}
                busy={setDefault.isPending}
              />
            ))}
          </ul>
        )}
      </SectionCard>

      <AddressDialog
        customer={customer}
        address={dialog.address}
        open={dialog.open}
        onOpenChange={(open) => setDialog((state) => ({ ...state, open }))}
      />
      <ConfirmDialog
        open={deleteState.open}
        onOpenChange={(open) => setDeleteState((state) => ({ ...state, open }))}
        title="Delete this address?"
        description={
          target?.isDefault && others > 0
            ? "This is the default address. Another saved address will become the default. Orders already placed keep their own copy of the address."
            : "Orders already placed keep their own copy of the address."
        }
        destructive
        confirmLabel="Delete address"
        pendingLabel="Deleting…"
        onConfirm={() => (target ? deleteAddress(target) : undefined)}
      >
        {target ? <AddressLines address={target} className="rounded-lg border bg-muted/30 p-3 text-sm" /> : null}
      </ConfirmDialog>
    </>
  );
}

function AddressCard({
  address,
  onEdit,
  onDelete,
  onSetDefault,
  settingDefault,
  busy,
}: {
  address: CustomerAddressDto;
  onEdit: () => void;
  onDelete: () => void;
  onSetDefault: () => void;
  settingDefault: boolean;
  busy: boolean;
}) {
  const title = address.label || (address.isDefault ? "Default address" : "Address");
  // Unlabelled addresses share a title: name the buttons by the street line too.
  const addressName = `${title} (${address.line1})`;
  return (
    <li className="flex flex-col gap-3 rounded-lg border p-3">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium text-foreground">{title}</p>
          {address.isDefault ? (
            <Badge variant="outline" className="border-emerald-200 bg-emerald-50 text-emerald-700">
              <Star aria-hidden="true" />
              Default
            </Badge>
          ) : null}
        </div>
        <p className="text-sm text-foreground">
          {address.name} · <span className="whitespace-nowrap tabular-nums">{formatPhone(address.phone)}</span>
        </p>
        <AddressLines address={address} className="text-sm text-muted-foreground" />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={onEdit} aria-label={`Edit ${addressName}`}>
          <Pencil aria-hidden="true" />
          Edit
        </Button>
        {address.isDefault ? null : (
          <Button
            size="sm"
            variant="outline"
            onClick={onSetDefault}
            disabled={busy}
            aria-busy={settingDefault || undefined}
            aria-label={`Set as default: ${addressName}`}
          >
            {settingDefault ? <Spinner aria-hidden="true" /> : null}
            Set as default
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          onClick={onDelete}
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          aria-label={`Delete ${addressName}`}
        >
          <Trash aria-hidden="true" />
          Delete
        </Button>
      </div>
    </li>
  );
}

function AddressLines({ address, className }: { address: CustomerAddressDto; className?: string }) {
  const lines = formatAddressLines({
    line1: address.line1,
    line2: address.line2 ?? undefined,
    landmark: address.landmark ?? undefined,
    city: address.city,
    state: address.state,
    pincode: address.pincode,
    country: address.country,
  });
  return (
    <address className={cn("not-italic", className)}>
      {lines.map((line, index) => (
        <span key={index} className="block">
          {line}
        </span>
      ))}
    </address>
  );
}
