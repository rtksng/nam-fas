"use client";

import type { CheckoutPaymentDto } from "@/modules/checkout/checkout.types";

/**
 * Razorpay Checkout (the payment window: UPI, cards, net banking, wallets). Its script is loaded only
 * when a customer pays. What comes back on success (the payment id and Razorpay's signature) is checked
 * by the shop's server (`/pay/verify`); the browser's word alone confirms nothing.
 */

export interface RazorpaySuccess {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayInstance {
  open: () => void;
  on: (event: "payment.failed", handler: (answer: { error?: { description?: string } }) => void) => void;
}

type RazorpayConstructor = new (options: Record<string, unknown>) => RazorpayInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

const SCRIPT_URL = "https://checkout.razorpay.com/v1/checkout.js";
let loading: Promise<RazorpayConstructor> | null = null;

function loadRazorpay(): Promise<RazorpayConstructor> {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  loading ??= new Promise<RazorpayConstructor>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => (window.Razorpay ? resolve(window.Razorpay) : reject(new Error("Razorpay did not load")));
    script.onerror = () => {
      loading = null;
      reject(new Error("Razorpay could not be loaded"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/** The maroon of the shop's theme, for Razorpay's window. */
const THEME_COLOR = "#882546";

/**
 * Opens Razorpay's window for an order's payment. Resolves with the success data, or null when the
 * customer closes the window without paying. A failed attempt stays in the window (they can try again);
 * `onFailure` hears about it.
 */
export async function payWithRazorpay(
  payment: CheckoutPaymentDto,
  onFailure: (message: string) => void,
): Promise<RazorpaySuccess | null> {
  const Razorpay = await loadRazorpay();
  return new Promise<RazorpaySuccess | null>((resolve) => {
    const checkout = new Razorpay({
      key: payment.keyId,
      order_id: payment.razorpayOrderId,
      amount: payment.amount,
      currency: payment.currency,
      name: payment.name,
      description: payment.description,
      prefill: payment.prefill,
      theme: { color: THEME_COLOR },
      handler: (answer: RazorpaySuccess) => resolve(answer),
      modal: { ondismiss: () => resolve(null), confirm_close: true },
    });
    checkout.on("payment.failed", (answer) =>
      onFailure(answer.error?.description ?? "The payment did not go through. You can try again."),
    );
    checkout.open();
  });
}
