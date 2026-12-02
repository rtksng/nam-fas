"use client";

import { Eye, EyeOff, Info, ShieldCheck, TriangleAlert } from "lucide-react";
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";

import { loginAction, type LoginFormState, type LoginStep } from "../actions";

export interface LoginFormProps {
  /** Already-sanitised admin path to return to after signing in. */
  callbackUrl: string;
  /** Informational message (e.g. session expired). */
  notice?: string | null;
  /** Error to show before the first attempt (e.g. from an Auth.js error redirect). */
  initialError?: string | null;
  /** "code" when a half-done two-step sign-in is still waiting (e.g. after a page reload). */
  initialStep?: LoginStep;
}

/** The sign-in card's body: email and password, then (with two-step sign-in on) the code. */
export function LoginForm({ callbackUrl, notice, initialError, initialStep = "password" }: LoginFormProps) {
  const [state, formAction, pending] = React.useActionState<LoginFormState, FormData>(loginAction, {
    step: initialStep,
    error: initialError ?? null,
    email: "",
  });

  return state.step === "code" ? (
    <CodeStep state={state} formAction={formAction} pending={pending} callbackUrl={callbackUrl} />
  ) : (
    <PasswordStep state={state} formAction={formAction} pending={pending} callbackUrl={callbackUrl} notice={notice} />
  );
}

interface StepProps {
  state: LoginFormState;
  formAction: (formData: FormData) => void;
  pending: boolean;
  callbackUrl: string;
}

function StepHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-6 flex flex-col gap-1">
      <h1 className="text-xl font-semibold tracking-tight text-foreground">{title}</h1>
      <p className="text-sm text-muted-foreground">{description}</p>
    </div>
  );
}

function ErrorAlert({ id, message }: { id: string; message: string }) {
  return (
    <div
      id={id}
      role="alert"
      className="flex items-start gap-2.5 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p>{message}</p>
    </div>
  );
}

function PasswordStep({ state, formAction, pending, callbackUrl, notice }: StepProps & { notice?: string | null }) {
  const [showPassword, setShowPassword] = React.useState(false);
  const passwordRef = React.useRef<HTMLInputElement>(null);
  const alertId = React.useId();

  // After a failed attempt the email is kept and the password cleared: put the cursor back there.
  React.useEffect(() => {
    if (state.error && state.email) passwordRef.current?.focus();
  }, [state]);

  const describedBy = state.error ? alertId : undefined;

  return (
    <>
      <StepHeading title="Sign in" description="Enter your email and password to manage your shop." />
      <form action={formAction} className="flex flex-col gap-6">
        <input type="hidden" name="callbackUrl" value={callbackUrl} />
        <input type="hidden" name="intent" value="password" />

        {state.error ? (
          <ErrorAlert id={alertId} message={state.error} />
        ) : notice ? (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2.5 text-sm text-sky-900"
          >
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p>{notice}</p>
          </div>
        ) : null}

        <FieldGroup className="gap-5">
          <Field>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input
              id="email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              required
              autoFocus={!state.email}
              maxLength={254}
              defaultValue={state.email}
              aria-invalid={state.error ? true : undefined}
              aria-describedby={describedBy}
              className="h-10"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="password">Password</FieldLabel>
            <InputGroup className="h-10">
              <InputGroupInput
                ref={passwordRef}
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                required
                autoFocus={Boolean(state.email)}
                maxLength={128}
                aria-invalid={state.error ? true : undefined}
                aria-describedby={describedBy}
              />
              <InputGroupAddon align="inline-end">
                {/* Visible text, not aria-label: the field must stay the only element labelled "password". */}
                <InputGroupButton
                  size="xs"
                  aria-controls="password"
                  onClick={() => setShowPassword((value) => !value)}
                  className="text-muted-foreground"
                >
                  {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  {showPassword ? "Hide" : "Show"}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </Field>
        </FieldGroup>

        <SubmitButton pending={pending} label="Sign in" pendingLabel="Signing in…" />
      </form>
    </>
  );
}

type CodeMode = "app" | "recovery";

function CodeStep({ state, formAction, pending, callbackUrl }: StepProps) {
  const [mode, setMode] = React.useState<CodeMode>("app");
  // Switching between app and recovery code hides the answer about the previous kind of code (until the
  // next answer arrives).
  const [hiddenAnswer, setHiddenAnswer] = React.useState<LoginFormState | null>(null);
  const codeRef = React.useRef<HTMLInputElement>(null);
  const alertId = React.useId();
  const hintId = React.useId();

  // After each answer (the form clears itself) and after switching the kind of code: cursor in the field.
  React.useEffect(() => {
    codeRef.current?.focus();
  }, [state, mode]);

  const error = state === hiddenAnswer ? null : state.error;
  const describedBy = [hintId, error ? alertId : null].filter(Boolean).join(" ");
  const app = mode === "app";

  function switchMode() {
    setMode(app ? "recovery" : "app");
    setHiddenAnswer(state);
  }

  return (
    <>
      <StepHeading
        title="Two-step sign-in"
        description={
          app
            ? "Open the authenticator app on your phone and enter the 6-digit code it shows for this shop."
            : "Enter one of the recovery codes you saved when you turned on two-step sign-in."
        }
      />
      <form action={formAction} className="flex flex-col gap-6">
        <input type="hidden" name="callbackUrl" value={callbackUrl} />

        {error ? <ErrorAlert id={alertId} message={error} /> : null}

        <Field>
          <FieldLabel htmlFor="code">{app ? "Code from the app" : "Recovery code"}</FieldLabel>
          <Input
            // A new field for each kind of code: its own keyboard, autofill and length.
            key={mode}
            ref={codeRef}
            id="code"
            name="code"
            type="text"
            inputMode={app ? "numeric" : "text"}
            autoComplete={app ? "one-time-code" : "off"}
            autoCapitalize={app ? undefined : "characters"}
            spellCheck={false}
            required
            maxLength={app ? 7 : 24}
            placeholder={app ? "123 456" : "XXXX-XXXX-XXXX-XXXX"}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className="h-10 font-mono text-base tracking-wider"
          />
          <FieldDescription id={hintId}>
            {app ? "The code changes every 30 seconds." : "Each recovery code works only once."}
          </FieldDescription>
        </Field>

        <SubmitButton pending={pending} label="Verify" pendingLabel="Checking…" name="intent" value="code" />

        <div className="flex flex-col items-center gap-2 border-t pt-4 text-sm">
          <Button type="button" variant="link" className="h-auto p-0" onClick={switchMode} disabled={pending}>
            <ShieldCheck aria-hidden="true" />
            {app ? "Use a recovery code instead" : "Use the authenticator app instead"}
          </Button>
          <Button
            type="submit"
            name="intent"
            value="restart"
            variant="link"
            formNoValidate
            className="h-auto p-0 text-muted-foreground"
            disabled={pending}
          >
            Start again
          </Button>
        </div>
      </form>
    </>
  );
}

function SubmitButton({
  pending,
  label,
  pendingLabel,
  name,
  value,
}: {
  pending: boolean;
  label: string;
  pendingLabel: string;
  name?: string;
  value?: string;
}) {
  return (
    <Button
      type="submit"
      size="lg"
      name={name}
      value={value}
      className="h-10 w-full text-sm"
      disabled={pending}
      aria-busy={pending || undefined}
    >
      {pending ? (
        <>
          <Spinner aria-hidden="true" />
          {pendingLabel}
        </>
      ) : (
        label
      )}
    </Button>
  );
}
