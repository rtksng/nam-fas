import "server-only";

import { createTransport } from "nodemailer";

import { getEnv, isSmtpConfigured } from "@/config/env";

/**
 * Outgoing email through SMTP (Nodemailer). One pooled transport per server process keeps a few SMTP
 * connections open and reuses them, so sending does not pay a TLS handshake per email. Nothing here
 * knows about orders: see `@/modules/notifications` for what is sent and when.
 */

export interface EmailAttachment {
  filename: string;
  content: Uint8Array;
  contentType: string;
}

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string | null;
  attachments?: EmailAttachment[];
}

export interface SentEmailInfo {
  messageId: string;
}

/** What the app needs from a mail transport; tests plug in a fake one. */
export interface EmailTransport {
  send(email: OutgoingEmail): Promise<SentEmailInfo>;
  /** Shown in the admin ("Sending from … through …"). */
  describe(): { from: string; host: string };
}

/** Brand of EmailSendError objects (`Symbol.for` gives every copy of this module the same symbol). */
const EMAIL_SEND_ERROR = Symbol.for("saree.EmailSendError");

/** A send failure, classified for the retry logic. */
export class EmailSendError extends Error {
  /**
   * `instanceof` must also accept errors from another copy of this module: Next.js loads it once for
   * instrumentation.ts (the background sender) and once for the routes, and the SMTP transport, shared
   * through globalThis, throws errors made by whichever copy created it.
   */
  static override [Symbol.hasInstance](value: unknown): value is EmailSendError {
    return typeof value === "object" && value !== null && EMAIL_SEND_ERROR in value;
  }

  /** True when retrying cannot help (e.g. the address was rejected). */
  readonly permanent: boolean;
  readonly [EMAIL_SEND_ERROR] = true;

  constructor(message: string, permanent: boolean, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "EmailSendError";
    this.permanent = permanent;
  }
}

/** Plain-language reason for a Nodemailer/SMTP error (stored on the email and shown to the admin). */
export function describeSmtpError(error: unknown): EmailSendError {
  if (error instanceof EmailSendError) return error;
  const details = (error ?? {}) as { code?: string; responseCode?: number; message?: string };
  const code = details.code ?? "";
  const responseCode = typeof details.responseCode === "number" ? details.responseCode : null;
  if (code === "EAUTH") {
    return new EmailSendError(
      "The mail server rejected the login. Check SMTP_USER and SMTP_PASSWORD (for Gmail, use an app password).",
      false,
      { cause: error },
    );
  }
  if (code === "EENVELOPE" || (responseCode !== null && responseCode >= 550 && responseCode <= 553)) {
    return new EmailSendError("The mail server refused this email address. Check that it is spelled correctly.", true, {
      cause: error,
    });
  }
  if (code === "ECONNECTION" || code === "ETIMEDOUT" || code === "ESOCKET" || code === "EDNS") {
    return new EmailSendError(
      "Could not reach the mail server. If this keeps happening, check SMTP_HOST and SMTP_PORT.",
      false,
      { cause: error },
    );
  }
  const text = (details.message ?? "The mail server did not accept the email.").replace(/\s+/g, " ").trim();
  // 5xx = the server refuses this message for good; 4xx and anything unknown may pass later.
  return new EmailSendError(text.slice(0, 300), responseCode !== null && responseCode >= 500, { cause: error });
}

/** A mail server on this same computer (a local relay): its traffic never leaves the machine. */
export function isLoopbackHost(host: string): boolean {
  const name = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return name === "localhost" || name === "::1" || /^127(\.\d{1,3}){3}$/.test(name);
}

function createSmtpTransport(): EmailTransport {
  const env = getEnv();
  const host = env.SMTP_HOST!;
  const from = env.EMAIL_FROM!;
  const secure = env.SMTP_SECURE ?? env.SMTP_PORT === 465;
  const transporter = createTransport({
    pool: true,
    maxConnections: 3,
    maxMessages: 100,
    host,
    port: env.SMTP_PORT,
    secure,
    // Sign-in codes and the password go over this connection: on port 587 the server must switch to
    // encryption (STARTTLS) or nothing is sent. Only a relay on this same computer may talk plainly.
    requireTLS: !secure && !isLoopbackHost(host),
    tls: { minVersion: "TLSv1.2" },
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? "" } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  return {
    async send(email) {
      try {
        const info = await transporter.sendMail({
          from,
          to: email.to,
          subject: email.subject,
          html: email.html,
          text: email.text,
          replyTo: email.replyTo ?? env.EMAIL_REPLY_TO ?? undefined,
          attachments: email.attachments?.map((attachment) => ({
            filename: attachment.filename,
            content: Buffer.from(attachment.content),
            contentType: attachment.contentType,
          })),
        });
        return { messageId: String(info.messageId ?? "") };
      } catch (error) {
        throw describeSmtpError(error);
      }
    },
    describe: () => ({ from, host }),
  };
}

const state = globalThis as unknown as {
  __emailTransport?: EmailTransport | null;
  __emailTestTransport?: EmailTransport | null;
};

/** True when emails can be sent (SMTP configured, or a test transport is plugged in). */
export function isEmailConfigured(): boolean {
  return Boolean(state.__emailTestTransport) || isSmtpConfigured();
}

/** The process-wide transport (created on first use), or null when email is not set up. */
export function getEmailTransport(): EmailTransport | null {
  if (state.__emailTestTransport) return state.__emailTestTransport;
  if (!isSmtpConfigured()) return null;
  state.__emailTransport ??= createSmtpTransport();
  return state.__emailTransport;
}

/** Tests only: route every email to `transport` (null restores normal behaviour). */
export function setEmailTransportForTesting(transport: EmailTransport | null): void {
  state.__emailTestTransport = transport;
}
