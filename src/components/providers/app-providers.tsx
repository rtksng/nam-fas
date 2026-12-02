"use client";

import { environmentManager, QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type * as React from "react";

import { TooltipProvider } from "@/components/ui/tooltip";
import { makeQueryClient } from "@/lib/http/query-client";

let browserQueryClient: QueryClient | undefined;

/**
 * One QueryClient per server render, and a single long-lived one in the browser. (Not useState: a
 * suspended first render would throw the client away.)
 */
function getQueryClient(): QueryClient {
  if (environmentManager.isServer()) return makeQueryClient();
  browserQueryClient ??= makeQueryClient();
  return browserQueryClient;
}

/** Client providers shared by every page: TanStack Query and Radix tooltips. */
export function AppProviders({ children }: { children: React.ReactNode }) {
  const queryClient = getQueryClient();
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={200}>{children}</TooltipProvider>
    </QueryClientProvider>
  );
}
