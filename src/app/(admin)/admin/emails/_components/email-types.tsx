"use client";

import { type UseQueryResult, useMutation, useQueryClient } from "@tanstack/react-query";
import { Eye } from "lucide-react";
import { toast } from "sonner";

import { ErrorState } from "@/components/shared/error-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { apiSend, getErrorMessage } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import {
  type CustomerEmailType,
  EMAIL_TYPE_INFO,
  type EmailSettingsDto,
} from "@/modules/notifications/notifications.types";

import { EmailPreviewDialog, useEmailPreview } from "./email-preview-dialog";

/** Every kind of customer email: what triggers it, an on/off switch and a preview. */
export function EmailTypes({ settings }: { settings: UseQueryResult<EmailSettingsDto> }) {
  const queryClient = useQueryClient();
  const preview = useEmailPreview();
  const toggle = useMutation({
    mutationFn: ({ type, enabled }: { type: CustomerEmailType; enabled: boolean }) =>
      apiSend<EmailSettingsDto>("PATCH", "/emails/settings", { types: { [type]: enabled } }),
    // The switch moves at once; it moves back if saving fails.
    onMutate: async ({ type, enabled }) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.emails.settings() });
      const previous = queryClient.getQueryData<EmailSettingsDto>(queryKeys.emails.settings());
      if (previous) {
        queryClient.setQueryData<EmailSettingsDto>(queryKeys.emails.settings(), {
          ...previous,
          types: previous.types.map((item) => (item.type === type ? { ...item, enabled } : item)),
        });
      }
      return { previous };
    },
    onSuccess: (updated, { type, enabled }) => {
      queryClient.setQueryData(queryKeys.emails.settings(), updated);
      toast.success(`“${EMAIL_TYPE_INFO[type].label}” emails turned ${enabled ? "on" : "off"}`);
    },
    onError: (error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.emails.settings(), context.previous);
      toast.error(getErrorMessage(error, "The change could not be saved. Please try again."));
    },
  });

  if (settings.isPending) {
    return (
      <div className="flex flex-col gap-2" role="status" aria-label="Loading email types">
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="h-16 w-full rounded-lg" />
        ))}
      </div>
    );
  }
  if (settings.isError) {
    return (
      <ErrorState
        title="The email types could not be loaded"
        error={settings.error}
        onRetry={() => void settings.refetch()}
        retrying={settings.isFetching}
      />
    );
  }

  return (
    <>
      <ul className="flex flex-col divide-y rounded-xl border bg-card" aria-label="Customer email types">
        {settings.data.types.map((item) => {
          const info = EMAIL_TYPE_INFO[item.type];
          const switchId = `email-type-${item.type}`;
          const pending = toggle.isPending && toggle.variables?.type === item.type;
          return (
            <li key={item.type} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <label htmlFor={switchId} className="font-medium">
                  {info.label}
                </label>
                <p className="text-sm text-muted-foreground">{info.trigger}</p>
              </div>
              <div className="flex items-center gap-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => preview.show({ type: item.type })}
                  aria-label={`Preview the ${info.label} email`}
                >
                  <Eye aria-hidden="true" />
                  Preview
                </Button>
                <div className="flex items-center gap-2">
                  <Switch
                    id={switchId}
                    checked={item.enabled}
                    disabled={pending}
                    onCheckedChange={(enabled) => toggle.mutate({ type: item.type, enabled })}
                    aria-describedby={`${switchId}-state`}
                  />
                  <span id={`${switchId}-state`} className="w-8 text-sm text-muted-foreground">
                    {item.enabled ? "On" : "Off"}
                  </span>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <EmailPreviewDialog target={preview.target} open={preview.open} onClose={preview.close} />
    </>
  );
}
