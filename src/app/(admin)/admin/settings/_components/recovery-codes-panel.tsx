"use client";

import { Copy, Download, KeyRound } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

import { recoveryCodesFileText } from "./two-factor-model";

/**
 * The new recovery codes, shown once: copy, download, and "I have saved them" before closing. Each
 * code signs in once instead of an app code (when the phone is lost, broken or not at hand).
 */
export function RecoveryCodesPanel({ codes, onDone }: { codes: readonly string[]; onDone: () => void }) {
  const { shopName } = useBusinessSettings();
  const [saved, setSaved] = React.useState(false);
  const savedId = React.useId();
  const listId = React.useId();

  async function copyCodes() {
    try {
      await navigator.clipboard.writeText(codes.join("\n"));
      toast.success("Recovery codes copied.", { description: "Paste them somewhere safe, away from your phone." });
    } catch {
      toast.error("Could not copy. Select the codes and copy them, or download them instead.");
    }
  }

  function downloadCodes() {
    const blob = new Blob([recoveryCodesFileText(codes, shopName, new Date())], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "admin-recovery-codes.txt";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
        <KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <p>
          Save these codes now: they are shown only once. If your phone is lost, each code lets you sign in one time
          instead of an app code. Keep them away from your phone, for example printed or in a password manager.
        </p>
      </div>
      <ul
        id={listId}
        aria-label="Recovery codes"
        className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-lg border bg-muted/40 px-4 py-3 font-mono text-sm tracking-wide sm:grid-cols-2"
      >
        {codes.map((code) => (
          <li key={code} className="select-all">
            {code}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => void copyCodes()} aria-controls={listId}>
          <Copy aria-hidden="true" />
          Copy codes
        </Button>
        <Button type="button" variant="outline" onClick={downloadCodes}>
          <Download aria-hidden="true" />
          Download as a file
        </Button>
      </div>
      <div className="flex items-start gap-2">
        <Checkbox id={savedId} checked={saved} onCheckedChange={(checked) => setSaved(checked === true)} />
        <Label htmlFor={savedId} className="leading-snug font-normal">
          I have saved these recovery codes somewhere safe
        </Label>
      </div>
      <div className="flex justify-end">
        <Button type="button" onClick={onDone} disabled={!saved}>
          Done
        </Button>
      </div>
    </div>
  );
}
