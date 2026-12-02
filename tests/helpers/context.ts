import { randomUUID } from "node:crypto";

import type { ServiceContext } from "@/lib/api/handler";
import { db } from "@/lib/db";

/** Creates the single admin row (password hash is irrelevant for service tests) and a context for it. */
export async function createTestAdmin(overrides: { email?: string; name?: string; passwordHash?: string } = {}) {
  return db.admin.create({
    data: {
      email: overrides.email ?? "owner@example.com",
      name: overrides.name ?? "Shop Owner",
      passwordHash: overrides.passwordHash ?? "$argon2id$v=19$m=19456,t=2,p=1$placeholder$placeholder",
    },
  });
}

export async function adminContext(): Promise<ServiceContext> {
  const existing = await db.admin.findFirst();
  const admin = existing ?? (await createTestAdmin());
  return { adminId: admin.id, requestId: `test-${randomUUID()}`, ipAddress: "127.0.0.1" };
}

export function systemContext(): ServiceContext {
  return { adminId: null, requestId: `test-system-${randomUUID()}` };
}

/** Random idempotency context for service calls. */
export function idempotency(scope: string) {
  return { scope, key: `test-${randomUUID()}`, requestHash: randomUUID().replace(/-/g, "") };
}
