import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

import { SignInForm } from "@/components/store/account/sign-in-form";
import { PageContainer } from "@/components/store/section-heading";
import { currentCustomerOrNull, storeSignInOptions } from "@/lib/store/customer-page";
import { safeNextPath } from "@/lib/store/next-path";

export const metadata: Metadata = { title: "Sign in", robots: { index: false, follow: false } };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Sign in or create an account (the same thing: an email code), then back to where the customer was. */
export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  await connection();
  const params = await searchParams;
  const next = safeNextPath(first(params.next));
  const options = storeSignInOptions();
  const reason = first(params.reason);
  // Signed in already: straight on (unless a fresh sign-in is asked for, before deleting the account).
  if (options.enabled && reason !== "delete" && (await currentCustomerOrNull())) redirect(next);

  return (
    <PageContainer className="flex justify-center py-12 sm:py-16">
      <div className="flex w-full max-w-md flex-col gap-6 border border-store-hairline bg-store-surface p-6 sm:p-10">
        <div className="flex flex-col gap-2 text-center">
          <h1 className="text-4xl">Sign in</h1>
          <p className="text-sm text-muted-foreground">
            {reason === "delete"
              ? "For your safety, sign in again to delete your account."
              : next === "/checkout"
                ? "Sign in to place your order. New here? The same steps create your account."
                : "New here? The same steps create your account."}
          </p>
        </div>
        {options.enabled ? (
          <SignInForm
            next={next}
            turnstileSiteKey={options.turnstileSiteKey}
            google={options.google}
            googleFailed={first(params.error) === "google"}
          />
        ) : (
          <p role="status" className="rounded-lg bg-muted px-4 py-3 text-center text-sm">
            Signing in is not available at the moment. Please try again later.
          </p>
        )}
      </div>
    </PageContainer>
  );
}
