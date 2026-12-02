import { useQuery } from "@tanstack/react-query";

import { formatDateTime } from "@/lib/datetime";
import { apiGet } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import {
  CUSTOMER_EMAIL_TYPES,
  EMAIL_STATUS_LABELS,
  EMAIL_TYPE_INFO,
  type EmailMessageDto,
  type EmailSettingsDto,
  type EmailStatus,
  type EmailType,
} from "@/modules/notifications/notifications.types";

/** Helpers shared by the Customer emails page and the order page's email card. */

export const EMAIL_TYPE_OPTIONS: { value: EmailType; label: string }[] = [
  ...CUSTOMER_EMAIL_TYPES,
  "TEST" as const,
  "SECURITY_ALERT" as const,
  "CUSTOMER_CODE" as const,
].map((type) => ({ value: type, label: EMAIL_TYPE_INFO[type].label }));

export const EMAIL_STATUS_OPTIONS: { value: EmailStatus; label: string }[] = (
  ["SENT", "PENDING", "SENDING", "FAILED", "SKIPPED"] as const
).map((status) => ({ value: status, label: EMAIL_STATUS_LABELS[status] }));

/** True while emails in the list are still on their way (the list then refreshes itself). */
export function hasEmailsInFlight(rows: readonly EmailMessageDto[] | undefined): boolean {
  return (rows ?? []).some((row) => row.status === "PENDING" || row.status === "SENDING");
}

/** Poll every 3 s while something is on its way; otherwise stay quiet. */
export function emailListRefetchInterval(rows: readonly EmailMessageDto[] | undefined): number | false {
  return hasEmailsInFlight(rows) ? 3000 : false;
}

/** Order emails can be sent again (to the same or a corrected address); test emails and alerts cannot. */
export function canResendEmail(email: Pick<EmailMessageDto, "orderId" | "status">): boolean {
  return email.orderId !== null && (email.status === "SENT" || email.status === "FAILED" || email.status === "SKIPPED");
}

/** One line under the status badge: why it failed, why it was not sent, or when it is retried. */
export function emailStatusDetail(email: EmailMessageDto, timeZone: string): string | null {
  switch (email.status) {
    case "PENDING":
      return email.attempts > 0 && email.nextAttemptAt
        ? `Will try again at ${formatDateTime(email.nextAttemptAt, timeZone)}${email.lastError ? `: ${email.lastError}` : ""}`
        : null;
    case "FAILED":
    case "SKIPPED":
      return email.lastError;
    default:
      return null;
  }
}

export function useEmailSettings() {
  return useQuery({
    queryKey: queryKeys.emails.settings(),
    queryFn: ({ signal }) => apiGet<EmailSettingsDto>("/emails/settings", undefined, { signal }),
  });
}
