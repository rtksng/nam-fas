import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getEnv, isCustomerAuthConfigured } from "@/config/env";
import type { CustomerPrincipal } from "@/modules/customer-accounts/customer-accounts.types";
import { getCurrentCustomer } from "@/modules/customer-accounts/customer-session";

/** The signed-in customer of this page request, or null (also when customer sign-in is off). */
export async function currentCustomerOrNull(): Promise<CustomerPrincipal | null> {
  if (!isCustomerAuthConfigured()) return null;
  return getCurrentCustomer(await headers(), "store-page");
}

/** A page for signed-in customers: the customer, or off to sign in (and back to `path` afterwards). */
export async function requireCustomerPage(path: string): Promise<CustomerPrincipal> {
  const customer = await currentCustomerOrNull();
  if (!customer) redirect(`/sign-in?next=${encodeURIComponent(path)}`);
  return customer;
}

/** What the website's sign-in and checkout pages need to show the bot check and Google's button. */
export function storeSignInOptions(): { enabled: boolean; turnstileSiteKey: string | null; google: boolean } {
  const env = getEnv();
  return {
    enabled: isCustomerAuthConfigured(env),
    turnstileSiteKey: env.TURNSTILE_SECRET_KEY && env.TURNSTILE_SITE_KEY ? env.TURNSTILE_SITE_KEY : null,
    google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
  };
}
