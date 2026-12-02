"use client";

import { ArrowLeft, Mail } from "lucide-react";
import Link from "next/link";
import * as React from "react";

import { Turnstile, type TurnstileHandle } from "@/components/store/turnstile";
import { Button } from "@/components/ui/button";
import { ApiError, authPost, getErrorMessage } from "@/lib/http/store-client";

/** Seconds between two codes to one address (the server counts the same). */
const RESEND_WAIT_SECONDS = 60;

const CODE_MESSAGES: Record<string, string> = {
  INVALID_OTP: "That code is not right. Check the latest email from us and try again.",
  OTP_EXPIRED: "That code has expired. Ask for a new one.",
  TOO_MANY_ATTEMPTS: "Too many wrong tries. Ask for a new code.",
};

function problemText(error: unknown): string {
  if (error instanceof ApiError) {
    if (CODE_MESSAGES[error.code]) return CODE_MESSAGES[error.code]!;
    if (/captcha/i.test(error.message)) return "Please complete the safety check, then try again.";
  }
  return getErrorMessage(error);
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.2 0 6-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9h-4v3.1A12 12 0 0 0 12 24z"
      />
      <path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.7V6.6h-4a12 12 0 0 0 0 10.8l4-3z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.4 6.6l4 3.1C6.3 6.9 8.9 4.8 12 4.8z" />
    </svg>
  );
}

/** Email code sign-in (and Google, when set up), then back to `next`. */
export function SignInForm({
  next,
  turnstileSiteKey,
  google,
  googleFailed,
}: {
  next: string;
  turnstileSiteKey: string | null;
  google: boolean;
  googleFailed: boolean;
}) {
  const [step, setStep] = React.useState<"email" | "code">("email");
  const [email, setEmail] = React.useState("");
  const [code, setCode] = React.useState("");
  const [token, setToken] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(
    googleFailed ? "Signing in with Google did not finish. Please try again, or use an email code." : null,
  );
  const [waitUntil, setWaitUntil] = React.useState(0);
  const [now, setNow] = React.useState(() => Date.now());
  const turnstile = React.useRef<TurnstileHandle>(null);
  const needsCheck = turnstileSiteKey !== null;
  const secondsLeft = Math.max(0, Math.ceil((waitUntil - now) / 1000));

  React.useEffect(() => {
    if (waitUntil <= Date.now()) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [waitUntil]);

  async function sendCode(event?: React.FormEvent) {
    event?.preventDefault();
    setError(null);
    const address = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError("Enter your email address.");
      return;
    }
    if (needsCheck && !token) {
      setError("Please complete the safety check first.");
      return;
    }
    setPending(true);
    try {
      await authPost("/email-otp/send-verification-otp", { email: address, type: "sign-in" }, { captchaToken: token });
      setEmail(address);
      setStep("code");
      setCode("");
      setWaitUntil(Date.now() + RESEND_WAIT_SECONDS * 1000);
      setNow(Date.now());
    } catch (problem) {
      setError(problemText(problem));
    } finally {
      setPending(false);
      turnstile.current?.reset();
    }
  }

  async function verify(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (!/^\d{6}$/.test(code)) {
      setError("Enter the 6-digit code from the email.");
      return;
    }
    setPending(true);
    try {
      await authPost("/sign-in/email-otp", { email, otp: code });
      // A full page load: every page then sees the new session.
      window.location.assign(next);
    } catch (problem) {
      setError(problemText(problem));
      setPending(false);
    }
  }

  async function signInWithGoogle() {
    setError(null);
    if (needsCheck && !token) {
      setError("Please complete the safety check first.");
      return;
    }
    setPending(true);
    try {
      const answer = await authPost<{ url?: string }>(
        "/sign-in/social",
        {
          provider: "google",
          callbackURL: next,
          errorCallbackURL: `/sign-in?error=google&next=${encodeURIComponent(next)}`,
        },
        { captchaToken: token },
      );
      if (!answer.url) throw new Error("Google sign-in could not start.");
      window.location.assign(answer.url);
    } catch (problem) {
      setError(problemText(problem));
      setPending(false);
      turnstile.current?.reset();
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {step === "email" ? (
        <form onSubmit={sendCode} className="flex flex-col gap-4" noValidate>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Email address
            <input
              type="email"
              autoComplete="email"
              inputMode="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              className="h-11 rounded-lg border border-input bg-card px-3 text-base font-normal outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          </label>
          {needsCheck ? (
            <Turnstile ref={turnstile} siteKey={turnstileSiteKey} action="sign-in" onToken={setToken} />
          ) : null}
          <Button type="submit" size="lg" className="h-12 text-sm tracking-[0.04em]" disabled={pending}>
            <Mail aria-hidden="true" />
            {pending ? "Sending…" : "Email me a sign-in code"}
          </Button>
          {google ? (
            <>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                or
                <span className="h-px flex-1 bg-border" />
              </div>
              <Button
                type="button"
                size="lg"
                variant="outline"
                className="h-12 bg-transparent text-sm tracking-[0.04em]"
                disabled={pending}
                onClick={signInWithGoogle}
              >
                <GoogleMark />
                Continue with Google
              </Button>
            </>
          ) : null}
        </form>
      ) : (
        <form onSubmit={verify} className="flex flex-col gap-4" noValidate>
          <p className="text-sm text-muted-foreground">
            We sent a 6-digit code to <span className="font-medium text-foreground">{email}</span>. It works for 5
            minutes.
          </p>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Sign-in code
            <input
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              className="h-12 rounded-lg border border-input bg-card px-3 text-center text-2xl font-semibold tracking-[0.5em] outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              aria-describedby="code-help"
            />
          </label>
          <Button type="submit" size="lg" className="h-12 text-sm tracking-[0.04em]" disabled={pending}>
            {pending ? "Signing in…" : "Sign in"}
          </Button>
          <div id="code-help" className="flex flex-col gap-3 text-sm">
            {needsCheck && secondsLeft === 0 ? (
              <Turnstile ref={turnstile} siteKey={turnstileSiteKey} action="sign-in" onToken={setToken} />
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setStep("email")}
                className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
                Use another email
              </button>
              <button
                type="button"
                onClick={() => void sendCode()}
                disabled={pending || secondsLeft > 0}
                className="font-medium text-primary underline decoration-primary/40 underline-offset-4 hover:decoration-primary disabled:text-muted-foreground disabled:no-underline"
              >
                {secondsLeft > 0 ? `Send a new code in ${secondsLeft} s` : "Send a new code"}
              </button>
            </div>
            <p className="text-xs text-muted-foreground">No email? Check your spam folder.</p>
          </div>
        </form>
      )}
      {error ? (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        By continuing you agree to our{" "}
        <Link href="/terms" className="underline underline-offset-2">
          terms of sale
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="underline underline-offset-2">
          privacy policy
        </Link>
        . No passwords: we email you a fresh code each time.
      </p>
    </div>
  );
}
