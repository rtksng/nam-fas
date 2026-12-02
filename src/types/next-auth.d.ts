import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface User {
    /** admin_sessions.id created at sign-in */
    sessionId?: string;
    /** admins.session_version at sign-in */
    sessionVersion?: number;
  }

  interface Session {
    sessionId?: string;
    user: {
      id: string;
    } & DefaultSession["user"];
  }
}
