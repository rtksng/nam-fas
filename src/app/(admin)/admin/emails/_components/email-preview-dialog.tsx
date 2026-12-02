"use client";

import { useQuery } from "@tanstack/react-query";
import * as React from "react";

import { ErrorState } from "@/components/shared/error-state";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiGet } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { EMAIL_TYPE_INFO, type EmailPreviewDto, type EmailType } from "@/modules/notifications/notifications.types";

/** What to preview: a kind of email with example data, or one email from the log. */
export type EmailPreviewTarget = { type: EmailType; messageId?: undefined } | { type: EmailType; messageId: string };

/** Open/close state for the preview dialog (the target stays set while it animates closed). */
export function useEmailPreview() {
  const [state, setState] = React.useState<{ target: EmailPreviewTarget | null; open: boolean }>({
    target: null,
    open: false,
  });
  return {
    ...state,
    show: React.useCallback((target: EmailPreviewTarget) => setState({ target, open: true }), []),
    close: React.useCallback(() => setState((current) => ({ ...current, open: false })), []),
  };
}

/**
 * Shows an email as the customer sees it, inside a sandboxed frame (no scripts, no access to this
 * page), plus its plain-text version.
 */
export function EmailPreviewDialog({
  target,
  open,
  onClose,
}: {
  target: EmailPreviewTarget | null;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={open && target !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-3 sm:max-w-3xl">
        {target ? <PreviewBody target={target} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function PreviewBody({ target }: { target: EmailPreviewTarget }) {
  const preview = useQuery({
    queryKey: queryKeys.emails.preview(target.messageId ? { messageId: target.messageId } : { type: target.type }),
    queryFn: ({ signal }) =>
      target.messageId
        ? apiGet<EmailPreviewDto>(`/emails/${target.messageId}/preview`, undefined, { signal })
        : apiGet<EmailPreviewDto>("/emails/preview", { type: target.type }, { signal }),
    staleTime: 60_000,
  });
  const label = EMAIL_TYPE_INFO[target.type].label;

  return (
    <>
      <DialogHeader>
        <DialogTitle>Preview: {label}</DialogTitle>
        <DialogDescription>
          {preview.data
            ? preview.data.source === "sample"
              ? "Filled in with an example order. Real emails show the customer's own order."
              : "As it reads now, with this order's current details (attachments are not shown)."
            : "Loading the email…"}
        </DialogDescription>
      </DialogHeader>
      {preview.isPending ? (
        <div className="flex flex-col gap-2" role="status" aria-label="Loading preview">
          <Skeleton className="h-5 w-2/3" />
          <Skeleton className="h-[50vh] w-full" />
        </div>
      ) : preview.isError ? (
        <ErrorState
          title="The preview could not be shown"
          error={preview.error}
          onRetry={() => void preview.refetch()}
          retrying={preview.isFetching}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <p className="text-sm">
            <span className="text-muted-foreground">Subject: </span>
            <span className="font-medium">{preview.data.subject}</span>
          </p>
          <Tabs defaultValue="html" className="min-h-0 flex-1">
            <TabsList>
              <TabsTrigger value="html">Email</TabsTrigger>
              <TabsTrigger value="text">Plain text</TabsTrigger>
            </TabsList>
            <TabsContent value="html" className="min-h-0">
              <iframe
                title={`${label} email preview`}
                sandbox=""
                srcDoc={preview.data.html}
                className="h-[60vh] w-full rounded-lg border bg-white"
              />
            </TabsContent>
            <TabsContent value="text" className="min-h-0">
              <pre className="h-[60vh] overflow-auto rounded-lg border bg-muted/30 p-4 text-sm whitespace-pre-wrap">
                {preview.data.text}
              </pre>
            </TabsContent>
          </Tabs>
        </div>
      )}
    </>
  );
}
