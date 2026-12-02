"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ImageIcon, MessageSquareQuote, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DateTimeText } from "@/components/shared/date-time-text";
import { SectionCard } from "@/components/shared/section-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { apiGet, apiSend, apiUrl } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import type { OrderDetailDto } from "@/modules/orders/orders.types";
import {
  RETURN_REQUEST_LIMITS,
  RETURN_REQUEST_REASON_LABELS,
  RETURN_REQUEST_STATUS_LABELS,
} from "@/modules/return-requests/return-requests.rules";
import type { ReturnRequestDto } from "@/modules/return-requests/return-requests.types";

import { invalidateOrderData } from "./use-order-data";

const STATUS_VARIANT: Record<ReturnRequestDto["status"], "default" | "secondary" | "outline"> = {
  PENDING: "default",
  APPROVED: "secondary",
  DECLINED: "outline",
};

/** Website return requests: what the customer asked, their photos, and accept or decline. */
export function ReturnRequestsCard({ order, className }: { order: OrderDetailDto; className?: string }) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.returnRequests.forOrder(order.id),
    queryFn: ({ signal }) => apiGet<ReturnRequestDto[]>(`/orders/${order.id}/return-requests`, undefined, { signal }),
  });
  const refresh = () => invalidateOrderData(queryClient, order.id);

  return (
    <SectionCard id="return-requests" title="Return requests from the website" className={className}>
      {query.isPending ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : query.isError ? (
        <p className="text-sm text-destructive">The return requests could not be loaded.</p>
      ) : (
        <div className="flex flex-col gap-6">
          {query.data.map((request) => (
            <ReturnRequestView key={request.id} request={request} onDecided={refresh} />
          ))}
        </div>
      )}
    </SectionCard>
  );
}

function ReturnRequestView({ request, onDecided }: { request: ReturnRequestDto; onDecided: () => Promise<void> }) {
  const photoUrl = (photoId: string) => apiUrl(`/return-requests/${request.id}/photos/${photoId}`);
  return (
    <article
      className="flex flex-col gap-3"
      aria-label={`Return request: ${RETURN_REQUEST_REASON_LABELS[request.reason]}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={STATUS_VARIANT[request.status]}>{RETURN_REQUEST_STATUS_LABELS[request.status]}</Badge>
        <span className="font-medium">{RETURN_REQUEST_REASON_LABELS[request.reason]}</span>
        <span className="text-sm text-muted-foreground">
          Asked <DateTimeText value={request.createdAt} />
        </span>
      </div>
      <ul className="list-disc pl-5 text-sm">
        {request.items.map((item) => (
          <li key={item.orderItemId}>
            {item.name} × {item.quantity}
          </li>
        ))}
      </ul>
      {request.details ? (
        <blockquote className="flex gap-2 rounded-md bg-muted/50 p-3 text-sm">
          <MessageSquareQuote className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="whitespace-pre-wrap">{request.details}</span>
        </blockquote>
      ) : null}
      {request.photos.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {request.photos.map((photo, index) => (
            <a
              key={photo.id}
              href={photoUrl(photo.id)}
              target="_blank"
              rel="noreferrer"
              className="block overflow-hidden rounded-md border focus-visible:outline-2 focus-visible:outline-ring"
              title="Open the photo"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- private photo served by the admin API */}
              <img
                src={photoUrl(photo.id)}
                alt={`Customer's photo ${index + 1}`}
                className="size-24 object-cover sm:size-28"
                loading="lazy"
              />
            </a>
          ))}
        </div>
      ) : (
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <ImageIcon className="size-4" aria-hidden="true" />
          No photos.
        </p>
      )}
      {request.status === "PENDING" ? (
        <div className="flex flex-wrap gap-2">
          <ConfirmDialog
            trigger={
              <Button size="sm">
                <Check aria-hidden="true" />
                Accept return
              </Button>
            }
            title="Accept this return?"
            description="A customer return is recorded for these items, and the customer is emailed. Arrange the pickup or tell them where to send the parcel; when it arrives, receive and inspect it under Returns, then refund."
            confirmLabel="Accept return"
            onConfirm={async () => {
              await apiSend("POST", `/return-requests/${request.id}/approve`);
              await onDecided();
              toast.success("Return accepted: it is recorded under Returns.");
            }}
          />
          <ConfirmDialog
            trigger={
              <Button size="sm" variant="outline">
                <X aria-hidden="true" />
                Decline
              </Button>
            }
            title="Decline this return request?"
            description="The customer gets an email with your reason."
            confirmLabel="Decline request"
            destructive
            reason={{
              label: "Reason for the customer",
              placeholder: "For example: the return window had passed, or the saree has been worn.",
              maxLength: RETURN_REQUEST_LIMITS.maxDeclineReason,
            }}
            onConfirm={async ({ reason }) => {
              await apiSend("POST", `/return-requests/${request.id}/decline`, { reason });
              await onDecided();
              toast.success("Return request declined: the customer has been emailed.");
            }}
          />
        </div>
      ) : request.status === "APPROVED" ? (
        <p className="text-sm text-muted-foreground">
          Accepted <DateTimeText value={request.decidedAt} />: the return is recorded under Returns.
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          Declined <DateTimeText value={request.decidedAt} />. Reason given: {request.decisionNote}
        </p>
      )}
    </article>
  );
}
