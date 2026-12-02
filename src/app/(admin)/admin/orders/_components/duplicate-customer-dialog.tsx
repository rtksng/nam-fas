"use client";

import { Users } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatPhone } from "@/lib/validation/phone";
import type { DuplicateCustomerMatch } from "@/modules/customers/customers.types";

export interface DuplicateCustomerDialogProps {
  /** Matches from the server's DUPLICATE_CUSTOMER response; null = closed. */
  matches: readonly DuplicateCustomerMatch[] | null;
  /** The details the admin typed, for comparison. */
  entered: { name: string; phone: string; email: string };
  onUseCustomer: (match: DuplicateCustomerMatch) => void;
  onCreateAnyway: () => void;
  onClose: () => void;
}

function matchedOnText(match: DuplicateCustomerMatch): string {
  const phone = match.matchedOn.includes("phone");
  const email = match.matchedOn.includes("email");
  if (phone && email) return "Same phone number and email";
  if (email) return "Same email";
  return "Same phone number";
}

/**
 * Shown when "New customer" matches an existing customer: use the existing record (keeps the order
 * history together) or create the new customer anyway. Either choice saves the order.
 */
export function DuplicateCustomerDialog({
  matches,
  entered,
  onUseCustomer,
  onCreateAnyway,
  onClose,
}: DuplicateCustomerDialogProps) {
  return (
    <Dialog open={matches !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="size-5 text-amber-600" aria-hidden="true" />
            This customer may already exist
          </DialogTitle>
          <DialogDescription>
            A saved customer has the same phone number or email as “{entered.name.trim() || "the new customer"}”. Use
            the saved customer to keep all their orders together, or create a separate customer anyway.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-2">
          {(matches ?? []).map((match) => (
            <li
              key={match.id}
              className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 flex-col text-sm">
                <span className="font-medium text-foreground">{match.name}</span>
                <span className="text-muted-foreground">
                  {formatPhone(match.phone)}
                  {match.email ? ` · ${match.email}` : ""}
                </span>
                <span className="text-xs text-amber-700">{matchedOnText(match)}</span>
              </div>
              <Button type="button" size="sm" onClick={() => onUseCustomer(match)} className="shrink-0">
                Use this customer
              </Button>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Go back
          </Button>
          <Button type="button" variant="outline" onClick={onCreateAnyway}>
            Create new customer anyway
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
