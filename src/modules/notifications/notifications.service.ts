import "server-only";

import { randomUUID } from "node:crypto";

import { getEnv } from "@/config/env";
import type { Prisma } from "@/generated/prisma/client";
import type { EmailType } from "@/generated/prisma/enums";
import type { ServiceContext } from "@/lib/api/handler";
import { pageMeta, pageToSkipTake, type Paginated } from "@/lib/api/pagination";
import { db, withTransaction } from "@/lib/db";
import { getEmailTransport } from "@/lib/email/mailer";
import { BusinessRuleError, NotFoundError } from "@/lib/errors";
import { escapeLikePattern } from "@/lib/like-pattern";
import { recordAudit } from "@/modules/audit/audit.service";
import { getSettings } from "@/modules/settings/settings.service";

import { EmailDataMissingError, loadEmail, loadShop } from "./notifications.context";
import { deliverClaimedEmail } from "./notifications.dispatcher";
import { scheduleEmailDispatch } from "./notifications.queue";
import { parseEmailToggles } from "./notifications.rules";
import type { ListEmailsQuery, ResendEmail, SendTestEmail, UpdateEmailSettings } from "./notifications.schemas";
import { renderCustomerEmail, sampleEmailInput } from "./notifications.templates";
import {
  CUSTOMER_EMAIL_TYPES,
  EMAIL_TYPE_INFO,
  type EmailMessageDto,
  type EmailPreviewDto,
  type EmailSettingsDto,
} from "./notifications.types";

/** Admin side of customer emails: the log, on/off switches, resends, test emails and previews. */

const NOT_SET_UP =
  "Email sending is not set up yet. Add the SMTP settings to the server's environment (see the setup steps on the Customer emails page).";

const messageSelect = {
  id: true,
  type: true,
  status: true,
  orderId: true,
  toEmail: true,
  subject: true,
  attempts: true,
  lastError: true,
  nextAttemptAt: true,
  sentAt: true,
  createdAt: true,
  requestedBy: true,
  order: { select: { orderNumber: true } },
} satisfies Prisma.EmailMessageSelect;

type MessageRow = Prisma.EmailMessageGetPayload<{ select: typeof messageSelect }>;

function toDto(row: MessageRow): EmailMessageDto {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    orderId: row.orderId,
    orderNumber: row.order?.orderNumber ?? null,
    toEmail: row.toEmail,
    subject: row.subject,
    attempts: row.attempts,
    lastError: row.lastError,
    nextAttemptAt: row.status === "PENDING" ? row.nextAttemptAt.toISOString() : null,
    sentAt: row.sentAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    manual: row.requestedBy !== null,
  };
}

/** The email log, newest first. */
export async function listEmailMessages(query: ListEmailsQuery): Promise<Paginated<EmailMessageDto>> {
  const search = query.search ? escapeLikePattern(query.search) : null;
  const where: Prisma.EmailMessageWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.type ? { type: query.type as EmailType } : {}),
    ...(query.orderId ? { orderId: query.orderId } : {}),
    ...(search
      ? {
          OR: [
            { toEmail: { contains: search, mode: "insensitive" } },
            { order: { orderNumber: { contains: search, mode: "insensitive" } } },
          ],
        }
      : {}),
  };
  const { skip, take } = pageToSkipTake(query.page, query.pageSize);
  const [total, rows] = await Promise.all([
    db.emailMessage.count({ where }),
    db.emailMessage.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take,
      select: messageSelect,
    }),
  ]);
  return { data: rows.map(toDto), meta: pageMeta(query.page, query.pageSize, total) };
}

/** Whether sending is set up, and which kinds of email are switched on. */
export async function getEmailSettings(): Promise<EmailSettingsDto> {
  const settings = await getSettings();
  const row = await db.businessSettings.findUnique({ where: { id: 1 }, select: { emailNotifications: true } });
  const toggles = parseEmailToggles(row?.emailNotifications);
  const transport = getEmailTransport();
  return {
    configured: transport !== null,
    sender: transport?.describe() ?? null,
    replyTo: getEnv().EMAIL_REPLY_TO ?? settings.businessEmail ?? null,
    types: CUSTOMER_EMAIL_TYPES.map((type) => ({
      type,
      enabled: toggles[type] ?? EMAIL_TYPE_INFO[type].defaultEnabled,
      defaultEnabled: EMAIL_TYPE_INFO[type].defaultEnabled,
    })),
  };
}

/** Switches kinds of customer email on or off. */
export async function updateEmailSettings(input: UpdateEmailSettings, ctx: ServiceContext): Promise<EmailSettingsDto> {
  await getSettings(); // makes sure the settings row exists
  await withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<{ email_notifications: unknown }[]>`
      SELECT email_notifications FROM business_settings WHERE id = 1 FOR UPDATE`;
    const before = parseEmailToggles(rows[0]?.email_notifications);
    const after = { ...before, ...input.types };
    await tx.businessSettings.update({ where: { id: 1 }, data: { emailNotifications: after } });
    const changes = Object.fromEntries(
      Object.entries(input.types).map(([type, enabled]) => [
        type,
        { from: before[type as keyof typeof before] ?? EMAIL_TYPE_INFO[type as EmailType].defaultEnabled, to: enabled },
      ]),
    );
    await recordAudit(tx, ctx, {
      action: "email.settings_updated",
      entityType: "settings",
      entityId: "1",
      summary: "Customer email settings changed",
      changes,
    });
  });
  return getEmailSettings();
}

/** Queues a copy of a logged email (optionally to a corrected address); it is sent within seconds. */
export async function resendEmail(id: string, input: ResendEmail, ctx: ServiceContext): Promise<EmailMessageDto> {
  if (!getEmailTransport()) throw new BusinessRuleError(NOT_SET_UP);
  const original = await db.emailMessage.findUnique({
    where: { id },
    select: { type: true, orderId: true, toEmail: true, payload: true, dedupeKey: true },
  });
  if (!original) throw new NotFoundError("Email");
  if (original.type === "SECURITY_ALERT") throw new BusinessRuleError("Security alerts cannot be sent again.");
  if (original.type === "CUSTOMER_CODE") {
    throw new BusinessRuleError("Sign-in codes cannot be sent again: the customer asks for a new one.");
  }
  if (original.type === "TEST" || !original.orderId) {
    throw new BusinessRuleError("Send a new test email instead.");
  }
  const baseKey = original.dedupeKey.split(":resend:")[0] ?? original.dedupeKey;
  const created = await withTransaction(async (tx) => {
    const row = await tx.emailMessage.create({
      data: {
        type: original.type,
        orderId: original.orderId,
        toEmail: input.toEmail ?? original.toEmail,
        payload: original.payload ?? {},
        dedupeKey: `${baseKey}:resend:${randomUUID()}`,
        requestedBy: ctx.adminId,
      },
      select: messageSelect,
    });
    await recordAudit(tx, ctx, {
      action: "email.resent",
      entityType: "email",
      entityId: row.id,
      summary: `"${EMAIL_TYPE_INFO[row.type].label}" email sent again for order ${row.order?.orderNumber ?? ""}`.trim(),
      changes: { originalEmailId: id, to: row.toEmail },
    });
    return row;
  });
  scheduleEmailDispatch();
  return toDto(created);
}

/** Sends a test email right away and reports the outcome (no retries). */
export async function sendTestEmail(input: SendTestEmail, ctx: ServiceContext): Promise<EmailMessageDto> {
  const transport = getEmailTransport();
  if (!transport) throw new BusinessRuleError(NOT_SET_UP);
  const row = await db.emailMessage.create({
    data: {
      type: "TEST",
      orderId: null,
      toEmail: input.to,
      dedupeKey: `TEST:${randomUUID()}`,
      status: "SENDING",
      claimedAt: new Date(),
      attempts: 1,
      requestedBy: ctx.adminId,
    },
    select: { id: true },
  });
  await deliverClaimedEmail(row.id, transport, { sent: 0, retrying: 0, failed: 0, skipped: 0 });
  const result = await db.emailMessage.findUniqueOrThrow({ where: { id: row.id }, select: messageSelect });
  await recordAudit(db, ctx, {
    action: "email.test_sent",
    entityType: "email",
    entityId: row.id,
    summary: `Test email to ${input.to}: ${result.status === "SENT" ? "sent" : "failed"}`,
  });
  return toDto(result);
}

/** A kind of email filled with made-up example data. */
export async function previewSampleEmail(type: EmailType): Promise<EmailPreviewDto> {
  const { shop, timeZone } = await loadShop();
  return { ...renderCustomerEmail(sampleEmailInput(type, shop, timeZone)), source: "sample" };
}

/** A logged email as it reads now (rendered from the order's current data, without attachments). */
export async function previewEmailMessage(id: string): Promise<EmailPreviewDto> {
  const message = await db.emailMessage.findUnique({
    where: { id },
    select: { type: true, orderId: true, payload: true },
  });
  if (!message) throw new NotFoundError("Email");
  // A customer's code is theirs alone: never shown in the admin, even while it waits to be sent.
  if (message.type === "CUSTOMER_CODE") throw new BusinessRuleError("Sign-in codes are never shown here.");
  try {
    const loaded = await loadEmail(message, { skipAttachments: true });
    return { ...renderCustomerEmail(loaded.input), source: message.orderId ? "order" : "sample" };
  } catch (error) {
    if (error instanceof EmailDataMissingError) throw new BusinessRuleError(error.message);
    throw error;
  }
}
