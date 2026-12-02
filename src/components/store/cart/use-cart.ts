"use client";

import { useCallback, useSyncExternalStore } from "react";

import {
  addCartLine,
  canAddToCart,
  type CartLine,
  cartUnitCount,
  parseCartLines,
  removeCartLine,
  setCartLineQuantity,
} from "@/lib/store/cart-lines";

/**
 * The cart, kept in this browser (localStorage) and shared by every tab: a change in one tab shows in
 * the others. Before the page has loaded it, the cart reads as empty.
 */
const STORAGE_KEY = "saree-cart-v1";
const EMPTY: CartLine[] = [];
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedLines: CartLine[] = EMPTY;

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null; // storage switched off (private mode in some browsers)
  }
}

function snapshot(): CartLine[] {
  const raw = readRaw();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedLines = parseCartLines(raw);
  }
  return cachedLines;
}

function write(lines: CartLine[]): void {
  try {
    if (lines.length === 0) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(lines));
  } catch {
    // Storage full or switched off: keep the cart for this page view at least.
    cachedRaw = JSON.stringify(lines);
    cachedLines = lines;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export interface Cart {
  lines: CartLine[];
  /** Units in the cart. */
  count: number;
  add: (variantId: string, quantity?: number) => void;
  setQuantity: (variantId: string, quantity: number) => void;
  remove: (variantId: string) => void;
  clear: () => void;
  canAdd: (variantId: string) => boolean;
}

export function useCart(): Cart {
  const lines = useSyncExternalStore(subscribe, snapshot, () => EMPTY);
  const add = useCallback((variantId: string, quantity = 1) => write(addCartLine(snapshot(), variantId, quantity)), []);
  const setQuantity = useCallback(
    (variantId: string, quantity: number) => write(setCartLineQuantity(snapshot(), variantId, quantity)),
    [],
  );
  const remove = useCallback((variantId: string) => write(removeCartLine(snapshot(), variantId)), []);
  const clear = useCallback(() => write([]), []);
  const canAdd = useCallback((variantId: string) => canAddToCart(snapshot(), variantId), []);
  return { lines, count: cartUnitCount(lines), add, setQuantity, remove, clear, canAdd };
}
