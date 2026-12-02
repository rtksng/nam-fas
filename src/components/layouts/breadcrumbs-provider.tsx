"use client";

import * as React from "react";

import type { BreadcrumbEntry } from "@/components/shared/breadcrumbs";

/**
 * Lets a page replace the header breadcrumbs that are otherwise derived from the URL (e.g. show the
 * order number instead of "Details"). A tiny external store keeps the header in sync without
 * re-rendering the page.
 */
interface BreadcrumbStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => readonly BreadcrumbEntry[] | null;
  set: (items: readonly BreadcrumbEntry[]) => number;
  clear: (token: number) => void;
}

function createBreadcrumbStore(): BreadcrumbStore {
  let current: { token: number; items: readonly BreadcrumbEntry[] } | null = null;
  let nextToken = 1;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => current?.items ?? null,
    set(items) {
      const token = nextToken++;
      current = { token, items };
      emit();
      return token;
    },
    clear(token) {
      if (current?.token !== token) return;
      current = null;
      emit();
    },
  };
}

const BreadcrumbStoreContext = React.createContext<BreadcrumbStore | null>(null);

export function BreadcrumbsProvider({ children }: { children: React.ReactNode }) {
  const [store] = React.useState(createBreadcrumbStore);
  return <BreadcrumbStoreContext.Provider value={store}>{children}</BreadcrumbStoreContext.Provider>;
}

const noopSubscribe = () => () => {};
const noOverride = () => null;

/** The breadcrumbs set by the current page, or null to use the URL-derived trail. */
export function useBreadcrumbOverride(): readonly BreadcrumbEntry[] | null {
  const store = React.useContext(BreadcrumbStoreContext);
  return React.useSyncExternalStore(store?.subscribe ?? noopSubscribe, store?.getSnapshot ?? noOverride, noOverride);
}

/**
 * Replaces the header breadcrumbs while the calling component is mounted. Pass undefined/null to keep
 * the URL-derived trail. `PageHeader` calls this for its `breadcrumbs` prop.
 */
export function useSetBreadcrumbs(items: readonly BreadcrumbEntry[] | null | undefined): void {
  const store = React.useContext(BreadcrumbStoreContext);
  const serialized = items ? JSON.stringify(items) : null;
  React.useEffect(() => {
    if (!store || serialized === null) return;
    const token = store.set(JSON.parse(serialized) as BreadcrumbEntry[]);
    return () => store.clear(token);
  }, [store, serialized]);
}
