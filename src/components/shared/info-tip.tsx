"use client";

import { Info } from "lucide-react";
import * as React from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export interface InfoTipProps {
  /** What the tip explains; the button is announced as "About {label}". */
  label: string;
  children: React.ReactNode;
  className?: string;
}

/**
 * Small "i" button with an explanation tooltip. Radix tooltips open on hover and keyboard focus only
 * and close on click, so a click or tap toggles this one: on a phone a tap is the only way to read it.
 */
export function InfoTip({ label, children, className }: InfoTipProps) {
  const [open, setOpen] = React.useState(false);
  // Radix closes an open tooltip on pointer down, before the click: remember what the tap started from.
  const openAtPointerDown = React.useRef<boolean | null>(null);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          onPointerDown={() => {
            openAtPointerDown.current = open;
          }}
          onClick={(event) => {
            // preventDefault() stops Radix's own click handler, which would close the tooltip.
            event.preventDefault();
            const wasOpen = openAtPointerDown.current ?? open;
            openAtPointerDown.current = null;
            setOpen(!wasOpen);
          }}
          className={cn(
            "inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
            className,
          )}
        >
          <Info className="size-3.5" aria-hidden="true" />
          <span className="sr-only">About {label}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-72 text-pretty">{children}</TooltipContent>
    </Tooltip>
  );
}
