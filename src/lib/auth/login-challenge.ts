import "server-only";

import { getEnv } from "@/config/env";

/**
 * Between the password and the two-step code, the sign-in page keeps the second-step token (see
 * `beginAdminLogin`) in this cookie: HttpOnly, SameSite=Strict and sent only to /login, so no script and
 * no other page ever sees it. The database stores only its hash, and it stops working after 5 minutes.
 */
export const LOGIN_CHALLENGE_COOKIE = "saree_login_challenge";
const LOGIN_CHALLENGE_PATH = "/login";

export function loginChallengeCookieOptions(maxAgeSeconds: number): {
  httpOnly: true;
  sameSite: "strict";
  secure: boolean;
  path: string;
  maxAge: number;
} {
  return {
    httpOnly: true,
    sameSite: "strict",
    secure: (getEnv().APP_URL ?? "").startsWith("https://"),
    path: LOGIN_CHALLENGE_PATH,
    maxAge: maxAgeSeconds,
  };
}

/** For `cookies().delete(...)`: a cookie is only removed with the path it was set on. */
export const LOGIN_CHALLENGE_COOKIE_REF = { name: LOGIN_CHALLENGE_COOKIE, path: LOGIN_CHALLENGE_PATH } as const;
