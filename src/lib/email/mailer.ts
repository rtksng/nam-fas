import "server-only";

import { createTransport } from "nodemailer";

import { getEnv, isEmailSetUp } from "@/config/env";

/**
 * Outgoing email: through SMTP (Nodemailer), or through Brevo's HTTPS API where the host blocks
 * outgoing SMTP (EMAIL_PROVIDER="brevo"; Railway's Hobby plan does). One transport per server process;
 * the SMTP one is pooled, keeping a few connections open so sending does not pay a TLS handshake per
 * email. Nothing here knows about orders: see `@/modules/notifications` for what is sent and when.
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

/** Brevo's transactional email endpoint (https://developers.brevo.com/reference/send-transac-email). */
export const BREVO_API_URL = "https://api.brevo.com/v3/smtp/email";
const BREVO_TIMEOUT_MS = 30_000;

/** `Shop name <shop@example.com>` or `shop@example.com` as Brevo's `{ name, email }`. */
export function parseMailbox(value: string): { email: string; name?: string } {
  const match = /^\s*"?([^"<]*?)"?\s*<\s*([^<>\s]+)\s*>\s*$/.exec(value);
  if (!match) return { email: value.trim() };
  const name = match[1]!.trim();
  return name ? { name, email: match[2]! } : { email: match[2]! };
}

/** Plain-language reason for a request Brevo refused (stored on the email and shown to the admin). */
export function describeBrevoError(status: number, body: string): EmailSendError {
  let said = "";
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed.message === "string") said = parsed.message.replace(/\s+/g, " ").trim().slice(0, 200);
  } catch {
    // Not JSON: nothing more to say than the status.
  }
  if (status === 401 || status === 403) {
    return new EmailSendError(
      "Brevo refused the API key. Check BREVO_API_KEY (Brevo → SMTP & API → API keys) and that the key is active.",
      false,
    );
  }
  if (status === 402) {
    return new EmailSendError(
      "Brevo has no sending credits left (the free plan sends 300 emails a day). The email will be tried again.",
      false,
    );
  }
  if (status === 429) {
    return new EmailSendError("Brevo is limiting how fast emails go out. The email will be tried again.", false);
  }
  if (status >= 500) {
    return new EmailSendError("Brevo had a problem and did not take the email. It will be tried again.", false);
  }
  if (/sender/i.test(said)) {
    return new EmailSendError(
      `Brevo does not accept the sender: add EMAIL_FROM's address as a sender in Brevo (Senders) and confirm it. Brevo said: ${said}`,
      false,
    );
  }
  if (/(email|recipient).*(invalid|not valid)|(invalid|not valid).*(email|recipient)/i.test(said)) {
    return new EmailSendError("Brevo refused this email address. Check that it is spelled correctly.", true);
  }
  // Any other 4xx: the same request would be refused again.
  return new EmailSendError(said || `Brevo did not accept the email (HTTP ${status}).`, status >= 400 && status < 500);
}

export interface BrevoTransportOptions {
  apiKey: string;
  /** EMAIL_FROM: a sender confirmed in Brevo (on your own domain once it is authenticated there). */
  from: string;
  replyTo?: string | null;
  /** Tests pass a fake; otherwise the platform's fetch. */
  fetchImpl?: typeof fetch;
}

/** Sends through Brevo's HTTPS API: no SMTP port is needed, only an outgoing HTTPS connection. */
export function createBrevoTransport(options: BrevoTransportOptions): EmailTransport {
  const sender = parseMailbox(options.from);
  const post = options.fetchImpl ?? fetch;
  return {
    async send(email) {
      const replyTo = email.replyTo ?? options.replyTo ?? null;
      const payload = {
        sender,
        to: [{ email: email.to }],
        subject: email.subject,
        htmlContent: email.html,
        textContent: email.text,
        ...(replyTo ? { replyTo: parseMailbox(replyTo) } : {}),
        ...(email.attachments?.length
          ? {
              attachment: email.attachments.map((attachment) => ({
                name: attachment.filename,
                content: Buffer.from(attachment.content).toString("base64"),
              })),
            }
          : {}),
      };
      let response: Response;
      try {
        response = await post(BREVO_API_URL, {
          method: "POST",
          headers: { "api-key": options.apiKey, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(BREVO_TIMEOUT_MS),
        });
      } catch (error) {
        throw new EmailSendError(
          "Could not reach Brevo. The email will be tried again; if this keeps happening, check the server's internet connection.",
          false,
          { cause: error },
        );
      }
      const body = await response.text().catch(() => "");
      if (!response.ok) throw describeBrevoError(response.status, body);
      let messageId = "";
      try {
        const parsed = JSON.parse(body) as { messageId?: unknown };
        if (typeof parsed.messageId === "string") messageId = parsed.messageId;
      } catch {
        // An empty or non-JSON answer to a successful send: the email still went.
      }
      return { messageId };
    },
    describe: () => ({ from: options.from, host: "Brevo (api.brevo.com)" }),
  };
}

const state = globalThis as unknown as {
  __emailTransport?: EmailTransport | null;
  __emailTestTransport?: EmailTransport | null;
};

/** True when emails can be sent or queued (email set up, or a test transport is plugged in). */
export function isEmailConfigured(): boolean {
  return Boolean(state.__emailTestTransport) || isEmailSetUp();
}

/** The process-wide transport (created on first use), or null when this app cannot send. */
export function getEmailTransport(): EmailTransport | null {
  if (state.__emailTestTransport) return state.__emailTestTransport;
  const env = getEnv();
  if (!isEmailSetUp(env)) return null;
  if (env.EMAIL_PROVIDER === "brevo") {
    // The shop app only queues emails for the admin app, and never holds the Brevo key.
    if (!env.BREVO_API_KEY) return null;
    state.__emailTransport ??= createBrevoTransport({
      apiKey: env.BREVO_API_KEY,
      from: env.EMAIL_FROM!,
      replyTo: env.EMAIL_REPLY_TO,
    });
  } else {
    state.__emailTransport ??= createSmtpTransport();
  }
  return state.__emailTransport;
}

/** Tests only: route every email to `transport` (null restores normal behaviour). */
export function setEmailTransportForTesting(transport: EmailTransport | null): void {
  state.__emailTestTransport = transport;
}
