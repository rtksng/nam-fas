import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ACCESS_JWT_HEADER,
  accessRefusal,
  resetAccessKeysForTesting,
  verifyAccessToken,
} from "@/lib/security/cloudflare-access";
import { proxy } from "@/proxy";

/** Cloudflare Access in front of the admin app (src/lib/security/cloudflare-access.ts). */

const TEAM = "https://saree-shop.cloudflareaccess.com";
const AUD = "a".repeat(64);
const settings = { teamDomain: TEAM, audience: AUD };

function keyPair(kid: string) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" } };
}

const current = keyPair("key-2026-11");
const other = keyPair("key-stranger");

function token(
  claims: Record<string, unknown> = {},
  options: { key?: KeyObject; kid?: string; alg?: string } = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: options.alg ?? "RS256", kid: options.kid ?? current.kid, typ: "JWT" };
  const payload = {
    aud: [AUD],
    iss: TEAM,
    email: "owner@example.test",
    type: "app",
    iat: now,
    nbf: now,
    exp: now + 600,
    ...claims,
  };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signed = `${encode(header)}.${encode(payload)}`;
  const signature = sign("RSA-SHA256", Buffer.from(signed), options.key ?? current.privateKey).toString("base64url");
  return `${signed}.${signature}`;
}

let published: object[];
let fetches: string[];

beforeEach(() => {
  resetAccessKeysForTesting();
  published = [current.jwk];
  fetches = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL) => {
      fetches.push(String(url));
      return Response.json({ keys: published });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CF_ACCESS_TEAM_DOMAIN;
  delete process.env.CF_ACCESS_AUD;
  delete process.env.APP_SURFACE;
});

describe("an Access token", () => {
  it("is accepted when Cloudflare signed it for this application and it is current", async () => {
    expect(await verifyAccessToken(token(), settings)).toBe(true);
    expect(fetches).toEqual([`${TEAM}/cdn-cgi/access/certs`]);
    // The keys are kept: no second fetch.
    expect(await verifyAccessToken(token(), settings)).toBe(true);
    expect(fetches).toHaveLength(1);
  });

  it("is refused when anything is off", async () => {
    const now = Math.floor(Date.now() / 1000);
    const refused = {
      missing: undefined,
      garbage: "not-a-token",
      "another application": token({ aud: ["b".repeat(64)] }),
      "another team": token({ iss: "https://someone-else.cloudflareaccess.com" }),
      expired: token({ exp: now - 120, iat: now - 900, nbf: now - 900 }),
      "not valid yet": token({ nbf: now + 600 }),
      "no expiry": token({ exp: undefined }),
      "signed by a stranger": token({}, { key: other.privateKey }),
      "unsigned (alg none)": `${token().split(".").slice(0, 2).join(".")}.`,
      "another algorithm": token({}, { alg: "HS256" }),
      "unknown key": token({}, { kid: "key-unknown", key: other.privateKey }),
    };
    for (const [why, value] of Object.entries(refused)) {
      expect(await verifyAccessToken(value, settings), why).toBe(false);
    }
  });

  it("is checked against new keys when Cloudflare rotates them", async () => {
    expect(await verifyAccessToken(token(), settings)).toBe(true);
    const next = keyPair("key-2026-12");
    published = [current.jwk, next.jwk];
    vi.useFakeTimers({ now: Date.now() + 2 * 60_000, toFake: ["Date"] });
    try {
      expect(await verifyAccessToken(token({}, { key: next.privateKey, kid: next.kid }), settings)).toBe(true);
      expect(fetches).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the admin's door with Access set up", () => {
  function setUp() {
    process.env.CF_ACCESS_TEAM_DOMAIN = TEAM;
    process.env.CF_ACCESS_AUD = AUD;
  }

  it("refuses the admin's paths without a valid token, and leaves everything else alone", async () => {
    setUp();
    for (const path of ["/admin/orders", "/login", "/api/v1/orders", "/api/auth/session"]) {
      const refused = await accessRefusal(new Headers(), path);
      expect(refused?.status, path).toBe(403);
      expect(await accessRefusal(new Headers({ [ACCESS_JWT_HEADER]: token() }), path), path).toBeNull();
    }
    for (const path of ["/", "/sarees", "/api/health", "/api/webhooks/razorpay", "/media/products/a.webp"]) {
      expect(await accessRefusal(new Headers(), path), path).toBeNull();
    }
  });

  it("is shut when Cloudflare's keys cannot be fetched at all", async () => {
    setUp();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("down", { status: 502 })),
    );
    expect((await accessRefusal(new Headers({ [ACCESS_JWT_HEADER]: token() }), "/admin"))?.status).toBe(403);
  });

  it("closes the admin pages in the proxy, and opens them with Access's token", async () => {
    setUp();
    process.env.APP_SURFACE = "admin";
    const refused = await proxy(new NextRequest("http://localhost:3311/admin/orders"));
    expect(refused.status).toBe(403);
    const allowed = await proxy(
      new NextRequest("http://localhost:3311/admin/orders", {
        headers: { [ACCESS_JWT_HEADER]: token(), cookie: "authjs.session-token=x" },
      }),
    );
    expect(allowed.headers.get("x-middleware-next")).toBe("1");
    // The shop's pages never wait for Access.
    process.env.APP_SURFACE = "all";
    expect(proxy(new NextRequest("http://localhost:3000/sarees"))).not.toBeInstanceOf(Promise);
  });

  it("does nothing until both settings are there", async () => {
    process.env.CF_ACCESS_TEAM_DOMAIN = TEAM;
    expect(await accessRefusal(new Headers(), "/admin")).toBeNull();
    process.env.APP_SURFACE = "admin";
    expect(proxy(new NextRequest("http://localhost:3311/login"))).not.toBeInstanceOf(Promise);
  });
});
