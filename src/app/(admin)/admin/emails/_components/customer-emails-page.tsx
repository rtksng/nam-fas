"use client";

import { Send } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { PageHeader } from "@/components/shared/page-header";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { EmailLog } from "./email-log";
import { SendTestEmailDialog } from "./email-send-dialogs";
import { EmailSetupStatus } from "./email-setup-status";
import { EmailTypes } from "./email-types";
import { useEmailSettings } from "./email-ui";

type EmailsTab = "log" | "types";

/** /admin/emails — what customers were emailed, which emails are on, and the sending set-up. */
export function CustomerEmailsPage() {
  const settings = useEmailSettings();
  const business = useBusinessSettings();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const tabParam = searchParams.get("tab");
  const tab: EmailsTab = tabParam === "types" ? "types" : "log";
  const [testOpen, setTestOpen] = React.useState(false);

  function changeTab(next: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (next === "types") params.set("tab", "types");
    else params.delete("tab");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }

  const configured = settings.data?.configured ?? false;
  return (
    <>
      <PageHeader
        title="Customer emails"
        description="Order updates emailed to your customers: what was sent, and which emails are switched on."
        actions={
          <Button
            type="button"
            variant="outline"
            onClick={() => setTestOpen(true)}
            disabled={!configured}
            title={configured ? undefined : "Connect an email account first"}
          >
            <Send aria-hidden="true" />
            Send test email
          </Button>
        }
      />
      <EmailSetupStatus settings={settings} />
      <Tabs value={tab} onValueChange={changeTab} className="gap-4">
        <TabsList>
          <TabsTrigger value="log">Sent emails</TabsTrigger>
          <TabsTrigger value="types">Email types</TabsTrigger>
        </TabsList>
        <TabsContent value="log">
          <EmailLog />
        </TabsContent>
        <TabsContent value="types">
          <EmailTypes settings={settings} />
        </TabsContent>
      </Tabs>
      <SendTestEmailDialog
        open={testOpen}
        defaultAddress={settings.data?.replyTo ?? business.businessEmail ?? ""}
        onClose={() => setTestOpen(false)}
      />
    </>
  );
}
