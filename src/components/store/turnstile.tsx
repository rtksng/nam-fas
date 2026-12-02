"use client";

import * as React from "react";

/**
 * Cloudflare Turnstile, the website's bot check (free): Cloudflare's script draws the check and hands
 * back a token, which goes with the request in the `x-captcha-response` header; the server asks
 * Cloudflare whether it is real. A token works once: `reset()` asks for a new one after each use.
 */

interface TurnstileApi {
  render: (
    element: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      theme?: "light" | "dark" | "auto";
      size?: "normal" | "flexible" | "compact";
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not load")));
    script.onerror = () => {
      loading = null;
      reject(new Error("Turnstile could not be loaded"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

export interface TurnstileHandle {
  /** Clears the used token and shows a fresh check. */
  reset: () => void;
}

export function Turnstile({
  siteKey,
  action,
  onToken,
  ref,
}: {
  siteKey: string;
  /** What the check is for ("sign-in", "order"): shown in Cloudflare's dashboard. */
  action?: string;
  onToken: (token: string | null) => void;
  ref?: React.Ref<TurnstileHandle>;
}) {
  const container = React.useRef<HTMLDivElement>(null);
  const widget = React.useRef<string | null>(null);
  const tokenCallback = React.useRef(onToken);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    tokenCallback.current = onToken;
  });

  React.useImperativeHandle(ref, () => ({
    reset: () => {
      tokenCallback.current(null);
      if (widget.current && window.turnstile) window.turnstile.reset(widget.current);
    },
  }));

  React.useEffect(() => {
    let cancelled = false;
    loadTurnstile()
      .then((api) => {
        if (cancelled || !container.current) return;
        widget.current = api.render(container.current, {
          sitekey: siteKey,
          action,
          theme: "light",
          size: "flexible",
          callback: (token) => tokenCallback.current(token),
          "expired-callback": () => tokenCallback.current(null),
          "error-callback": () => tokenCallback.current(null),
        });
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
      widget.current = null;
    };
  }, [siteKey, action]);

  return (
    <div className="flex flex-col gap-1">
      {/* Cloudflare draws its own widget here (its accessibility is theirs); the attribute marks it for checks. */}
      <div ref={container} data-bot-check="" className="min-h-[65px]" />
      {failed ? (
        <p className="text-sm text-destructive" role="alert">
          The safety check could not load. Check your internet connection, then reload the page.
        </p>
      ) : null}
    </div>
  );
}
