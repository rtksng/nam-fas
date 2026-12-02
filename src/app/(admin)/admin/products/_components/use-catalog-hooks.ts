"use client";

import { useQuery } from "@tanstack/react-query";
import { usePathname, useSearchParams } from "next/navigation";
import * as React from "react";

import type { CategoryDto } from "@/modules/categories/categories.types";

import { categoryOptionsQuery } from "./catalog-api";

const NO_CATEGORIES: CategoryDto[] = [];

/** Every non-archived category (for pickers and filters). */
export function useCategoryOptions() {
  const query = useQuery(categoryOptionsQuery());
  return { ...query, categories: query.data?.data ?? NO_CATEGORIES };
}

/**
 * Asks the browser to confirm before closing or reloading the tab while a form has unsaved changes.
 * (In-app links are not intercepted.)
 */
export function useUnsavedChangesWarning(when: boolean) {
  React.useEffect(() => {
    if (!when) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [when]);
}

/**
 * A tab (or other view choice) kept in the URL query (`?tab=images`) so reloads and links keep it.
 * Updates use `history.replaceState`, which Next.js syncs with `useSearchParams`.
 */
export function useQueryTab<T extends string>(key: string, values: readonly T[], fallback: T): [T, (next: T) => void] {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const raw = searchParams.get(key);
  const current = raw && (values as readonly string[]).includes(raw) ? (raw as T) : fallback;
  const setCurrent = React.useCallback(
    (next: T) => {
      const params = new URLSearchParams(window.location.search);
      if (next === fallback) params.delete(key);
      else params.set(key, next);
      const query = params.toString();
      window.history.replaceState(null, "", query ? `${pathname}?${query}` : pathname);
    },
    [fallback, key, pathname],
  );
  return [current, setCurrent];
}
