import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { BrandMark } from "@/components/shared/brand-mark";
import { APP_NAME } from "@/config/constants";
import { getCurrentAdmin } from "@/lib/auth/current-admin";
import { LOGIN_CHALLENGE_COOKIE } from "@/lib/auth/login-challenge";
import { resolveCallbackUrl } from "@/lib/http/callback-url";
import { isLoginChallengePending } from "@/modules/auth/auth.service";
import { getSettings } from "@/modules/settings/settings.service";

import { LoginForm } from "./_components/login-form";
import { ResetClientCache } from "./_components/reset-client-cache";

export const metadata: Metadata = { title: "Sign in" };

function firstValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Messages for Auth.js error redirects (`pages.error = "/login"`). */
function authErrorMessage(code: string | undefined): string | null {
  if (!code) return null;
  return code === "CredentialsSignin" ? "Invalid email or password." : "Sign-in failed. Please try again.";
}

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const callbackUrl = resolveCallbackUrl(firstValue(params.callbackUrl));

  // Already signed in (valid, non-revoked session): go straight to the requested admin page.
  if (await getCurrentAdmin()) redirect(callbackUrl);

  const settings = await getSettings().catch(() => null);
  const shopName = settings?.shopName ?? APP_NAME;
  const notice = firstValue(params.reason) === "expired" ? "Your session has ended. Please sign in again." : null;
  // A reload half-way through two-step sign-in stays on the code step while its 5 minutes last.
  const challenge = (await cookies()).get(LOGIN_CHALLENGE_COOKIE)?.value;
  const codeStep = await isLoginChallengePending(challenge).catch(() => false);

  return (
    <main className="flex min-h-svh flex-col items-center justify-center bg-sidebar px-4 py-10">
      <div className="flex w-full max-w-sm flex-col gap-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <BrandMark shopName={shopName} logoUrl={settings?.logoUrl} className="size-12 rounded-xl text-lg" />
          <div className="flex flex-col gap-0.5">
            <p className="text-base font-semibold text-foreground">{shopName}</p>
            <p className="text-sm text-muted-foreground">Shop admin</p>
          </div>
        </div>

        <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
          <div aria-hidden="true" className="h-1 bg-primary" />
          <div className="px-6 pt-6 pb-7 sm:px-8">
            <LoginForm
              callbackUrl={callbackUrl}
              notice={notice}
              initialError={authErrorMessage(firstValue(params.error))}
              initialStep={codeStep ? "code" : "password"}
            />
          </div>
        </div>

        <p className="text-center text-xs leading-relaxed text-muted-foreground">
          Forgot your password? Ask the person who set up this system to reset it for you.
        </p>
      </div>
      <ResetClientCache />
    </main>
  );
}
