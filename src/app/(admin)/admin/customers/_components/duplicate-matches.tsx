"use client";

import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import type * as React from "react";

import { ROUTES } from "@/config/constants";
import { formatPhone } from "@/lib/validation/phone";
import type { DuplicateCustomerMatch } from "@/modules/customers/customers.types";

import { describeMatchedOn } from "./customer-model";

export interface DuplicateMatchesProps {
  matches: DuplicateCustomerMatch[];
  /** "create" → "Create anyway"; "update" → "Save anyway" wording. */
  mode: "create" | "update";
  /** Actions under the list, e.g. the "Create anyway" button. */
  children?: React.ReactNode;
}

/** Existing customers with the same phone number or email (409 DUPLICATE_CUSTOMER), with links to them. */
export function DuplicateMatches({ matches, mode, children }: DuplicateMatchesProps) {
  return (
    <div role="alert" className="flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
      <div className="flex gap-2.5">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-amber-700" aria-hidden="true" />
        <div className="flex flex-col gap-0.5">
          <p className="font-medium text-amber-900">
            {matches.length === 1 ? "This customer may already exist" : "These customers may already exist"}
          </p>
          <p className="text-amber-900/80">
            {mode === "create"
              ? "Open the existing customer instead, change the phone number or email, or create a separate customer anyway."
              : "Another customer has the same phone number or email. Change it, or save anyway if they really are different people."}
          </p>
        </div>
      </div>
      {matches.length > 0 ? (
        <ul className="flex flex-col divide-y divide-amber-200 rounded-md border border-amber-200 bg-background">
          {matches.map((match) => (
            <li key={match.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2">
              <div className="flex min-w-0 flex-col">
                <Link
                  href={`${ROUTES.customers}/${match.id}`}
                  className="truncate font-medium text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                >
                  {match.name}
                </Link>
                <span className="truncate text-xs text-muted-foreground">
                  {formatPhone(match.phone)}
                  {match.email ? ` · ${match.email}` : ""}
                </span>
              </div>
              <span className="text-xs font-medium text-amber-800">{describeMatchedOn(match)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {children ? <div className="flex flex-wrap items-center justify-end gap-2">{children}</div> : null}
    </div>
  );
}
