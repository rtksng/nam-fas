import "server-only";

import NextAuth, { CredentialsSignin } from "next-auth";
import Credentials from "next-auth/providers/credentials";

import { ADMIN_SESSION_MAX_HOURS } from "@/config/constants";
import { logger } from "@/lib/logger";
import { getClientIp, getUserAgent, newRequestId } from "@/lib/security/request";
import { loginTicketSchema } from "@/modules/auth/auth.schemas";
import {
  InvalidCredentialsError,
  redeemLoginTicket,
  revokeAdminSession,
  validateAdminSession,
} from "@/modules/auth/auth.service";

/** Error code surfaced to the sign-in page. */
export class InvalidLoginError extends CredentialsSignin {
  override code = "invalid_credentials";
}

/** JWT claims are untyped at runtime; narrow them explicitly. */
function readSid(token: Record<string, unknown>): string | undefined {
  return typeof token.sid === "string" ? token.sid : undefined;
}
function readSessionVersion(token: Record<string, unknown>): number | undefined {
  return typeof token.sv === "number" ? token.sv : undefined;
}

/**
 * Session lifetime model:
 * - The encrypted JWT cookie lives at most ABSOLUTE_SESSION_SECONDS (absolute timeout). With the JWT
 *   strategy Auth.js does not roll the cookie on plain `auth()` calls, so the idle timeout is enforced
 *   server-side by `admin_sessions.expires_at`, which slides by SESSION_MAX_AGE_HOURS on activity.
 * - Every read re-validates the session row and the admin's session version (logout / password change).
 */
const ABSOLUTE_SESSION_SECONDS = ADMIN_SESSION_MAX_HOURS * 3600;

export const { handlers, auth, signIn, signOut } = NextAuth({
  secret: process.env.AUTH_SECRET,
  trustHost: true,
  session: {
    strategy: "jwt",
    maxAge: ABSOLUTE_SESSION_SECONDS,
  },
  // Auth.js's own pages are never shown (the admin signs out with the app's own button).
  pages: { signIn: "/login", signOut: "/login", error: "/login" },
  providers: [
    Credentials({
      id: "credentials",
      name: "Login ticket",
      /**
       * Accepts ONLY a single-use login ticket, never an email and password: the sign-in page's server
       * action checks the password and the two-step code first (`@/modules/auth/auth.service`), so a
       * request straight to /api/auth/callback/credentials cannot skip either step.
       */
      credentials: { ticket: { type: "text" } },
      async authorize(credentials, request) {
        const parsed = loginTicketSchema.safeParse(credentials);
        if (!parsed.success) throw new InvalidLoginError();
        const headers = request.headers;
        try {
          const admin = await redeemLoginTicket({
            ticket: parsed.data.ticket,
            ipAddress: getClientIp(headers),
            userAgent: getUserAgent(headers),
            requestId: newRequestId(headers),
          });
          return {
            id: admin.id,
            name: admin.name,
            email: admin.email,
            sessionId: admin.sessionId,
            sessionVersion: admin.sessionVersion,
          };
        } catch (error) {
          if (!(error instanceof InvalidCredentialsError)) logger.error("login failed unexpectedly", { error });
          throw new InvalidLoginError();
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user, trigger }) {
      // `user` is only present on sign-in; client-supplied `update` payloads are ignored entirely.
      if (trigger === "signIn" && user) {
        token.sub = user.id;
        token.sid = user.sessionId;
        token.sv = user.sessionVersion;
        return token;
      }
      // Every session read re-validates the server-side session (revocation, expiry, password change).
      const valid = await validateAdminSession(readSid(token), readSessionVersion(token), token.sub).catch(
        (error: unknown) => {
          logger.error("session validation failed", { error });
          return false;
        },
      );
      return valid ? token : null;
    },
    session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      session.sessionId = readSid(token);
      return session;
    },
  },
  events: {
    async signOut(message) {
      const token = "token" in message ? message.token : null;
      const sid = token ? readSid(token) : undefined;
      if (sid) {
        await revokeAdminSession(sid, {
          adminId: typeof token?.sub === "string" ? token.sub : null,
          requestId: "signout",
        }).catch((error: unknown) => logger.warn("session revoke failed", { error }));
      }
    },
  },
  logger: {
    error(error) {
      // CredentialsSignin errors are expected (wrong password / throttled); keep them out of error logs.
      if (error instanceof CredentialsSignin) return;
      logger.error("auth error", { error });
    },
    warn(code) {
      logger.warn("auth warning", { code });
    },
  },
});
