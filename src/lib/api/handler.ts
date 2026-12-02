import "server-only";

import type { NextRequest } from "next/server";
import type { z } from "zod";

import { IDEMPOTENCY } from "@/config/constants";
import { getEnv, isCustomerAuthConfigured } from "@/config/env";
import { getCurrentAdmin, type AdminPrincipal } from "@/lib/auth/current-admin";
import type { CustomerPrincipal } from "@/modules/customer-accounts/customer-accounts.types";
import {
  AppError,
  ForbiddenError,
  NotFoundError,
  UnauthenticatedError,
  UnsupportedMediaTypeError,
  ValidationError,
} from "@/lib/errors";
import { mapDatabaseError } from "@/lib/errors/prisma";
import { hashRequest, type IdempotencyContext } from "@/lib/idempotency";
import { logger } from "@/lib/logger";
import { assertRateLimit, consumeDbRateLimit, consumeMemoryRateLimit } from "@/lib/rate-limit";
import { accessRefusal } from "@/lib/security/cloudflare-access";
import { assertSameOrigin, getClientIp, getUserAgent, ipRateLimitKey, newRequestId } from "@/lib/security/request";
import { servesPath } from "@/lib/surface";
import { idempotencyKeySchema } from "@/lib/validation/common";
import { zodToValidationError } from "@/lib/validation/zod-errors";

import { readBodyBytes } from "./body";
import { documentErrorResponse, errorResponse } from "./responses";

/** Context passed from route handlers to services (audit + logging). */
export interface ServiceContext {
  /** NULL for system actors (courier webhooks) and for customers. */
  adminId: string | null;
  /** The website customer acting on their own account (customer routes), recorded as the actor. */
  customerId?: string | null;
  requestId: string;
  ipAddress?: string;
  userAgent?: string;
}

export const SYSTEM_CONTEXT: ServiceContext = { adminId: null, requestId: "system" };

/** "admin": the admin's session; "customer": a website customer's session (shop app); "public": none. */
type AuthMode = "admin" | "public" | "customer";

interface RateLimitOptions {
  /** Requests allowed per window. Defaults to API_RATE_LIMIT_PER_MINUTE per 60 s. */
  limit?: number;
  windowSeconds?: number;
  /** "db" = shared across instances (security-sensitive endpoints). Default "memory". */
  store?: "memory" | "db";
  /** Bucket name; defaults to "api". */
  bucket?: string;
}

interface HandlerOptions<P extends z.ZodType, Q extends z.ZodType, B extends z.ZodType> {
  auth?: AuthMode;
  params?: P;
  query?: Q;
  /** JSON body schema. */
  body?: B;
  /** Accept multipart/form-data (body schema is ignored; use `formData`). */
  multipart?: { maxBytes: number };
  /** Keep the raw body (webhooks): as bytes for signature checks, and as text. */
  rawBody?: { maxBytes: number };
  /**
   * Idempotency-Key handling for this endpoint. `excludeFromHash` names body fields left out of the stored
   * request hash: secrets such as a password or a two-step code must never be stored, even hashed.
   */
  idempotency?: { scope: string; required?: boolean; excludeFromHash?: readonly string[] };
  rateLimit?: RateLimitOptions | false;
  /** Skip the Origin/CSRF check (webhooks only — they authenticate with provider secrets). */
  skipOriginCheck?: boolean;
  /** Max JSON body size in bytes (default 1 MiB). */
  maxJsonBytes?: number;
  /**
   * Runs right after the path parameters are parsed, before rate limiting and before the body is read
   * (e.g. a webhook's shared-secret check, so unauthenticated traffic costs no database write or buffer).
   */
  preflight?: (request: NextRequest, params: z.output<P>) => void | Promise<void>;
  /**
   * A file opened in a browser tab (a PDF), named for its error page (e.g. "The invoice"): when the
   * browser asks for a page, an error is shown as a short page in plain words instead of JSON.
   */
  document?: string;
}

export interface HandlerArgs<P, Q, B> {
  request: NextRequest;
  params: P;
  query: Q;
  body: B;
  formData?: FormData;
  rawBody?: string;
  /** The exact bytes of the body (with `rawBody`), for signature checks. */
  rawBytes?: Uint8Array;
  admin: AdminPrincipal | null;
  /** The signed-in website customer (auth "customer"). */
  customer: CustomerPrincipal | null;
  ctx: ServiceContext;
  idempotency?: IdempotencyContext;
  requestId: string;
}

type RouteContext = { params: Promise<Record<string, string | string[] | undefined>> };

const DEFAULT_MAX_JSON_BYTES = 1024 * 1024;

function searchParamsToObject(searchParams: URLSearchParams): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) output[key] = value;
  return output;
}

async function readJsonBody(request: NextRequest, maxBytes: number): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  const text = new TextDecoder().decode(await readBodyBytes(request, maxBytes));
  if (!text.trim()) return {};
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new UnsupportedMediaTypeError("Content-Type must be application/json.");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ValidationError("Malformed JSON body.");
  }
}

/** A copy of a JSON body without the named fields (for hashing). */
function withoutFields(body: unknown, fields: readonly string[] | undefined): unknown {
  if (!fields?.length || typeof body !== "object" || body === null || Array.isArray(body)) return body;
  return Object.fromEntries(Object.entries(body).filter(([key]) => !fields.includes(key)));
}

function parseWith<S extends z.ZodType>(schema: S | undefined, input: unknown, label: string): z.output<S> {
  if (!schema) return input as z.output<S>;
  const result = schema.safeParse(input);
  if (!result.success) throw zodToValidationError(result.error, `Invalid ${label}.`);
  return result.data;
}

/**
 * Wraps a route handler with: request id, the app's door (APP_SURFACE), rate limiting, origin (CSRF) check,
 * authentication,
 * Zod validation of params/query/body, Idempotency-Key parsing, error mapping and request logging.
 */
export function apiHandler<
  P extends z.ZodType = z.ZodType<Record<string, never>>,
  Q extends z.ZodType = z.ZodType<Record<string, never>>,
  B extends z.ZodType = z.ZodType<Record<string, never>>,
>(
  options: HandlerOptions<P, Q, B>,
  handler: (args: HandlerArgs<z.output<P>, z.output<Q>, z.output<B>>) => Promise<Response>,
) {
  return async function routeHandler(request: NextRequest, routeContext: RouteContext): Promise<Response> {
    const startedAt = Date.now();
    const requestId = newRequestId(request.headers);
    const ipAddress = getClientIp(request.headers);
    const method = request.method.toUpperCase();
    const path = request.nextUrl.pathname;
    let adminId: string | null = null;
    let customer: CustomerPrincipal | null = null;
    let customerUserId: string | null = null;
    let status = 500;

    try {
      // The door: the shop app does not serve the admin API, nor the admin app the shop's (src/lib/surface.ts).
      if (!servesPath(getEnv().APP_SURFACE, path)) throw new NotFoundError("Endpoint");
      // Cloudflare Access, when set up: the admin API only with its signed token.
      if (await accessRefusal(request.headers, path)) {
        throw new ForbiddenError("Sign in through Cloudflare Access first.");
      }
      if (!options.skipOriginCheck) assertSameOrigin(request);

      const authMode = options.auth ?? "admin";
      let admin: AdminPrincipal | null = null;
      if (authMode === "admin") {
        admin = await getCurrentAdmin();
        if (!admin) throw new UnauthenticatedError();
        adminId = admin.id;
      }
      if (authMode === "customer") {
        if (!isCustomerAuthConfigured()) throw new NotFoundError("Endpoint");
        // Loaded here only, so the admin's routes never load the customers' sign-in library.
        const { getCurrentCustomer } = await import("@/modules/customer-accounts/customer-session");
        customer = await getCurrentCustomer(request.headers, requestId);
        if (!customer) throw new UnauthenticatedError();
        customerUserId = customer.userId;
      }

      const rawParams = await routeContext.params;
      const params = parseWith(options.params, rawParams ?? {}, "path parameters");
      if (options.preflight) await options.preflight(request, params);

      if (options.rateLimit !== false) {
        const rl = options.rateLimit ?? {};
        const limit = rl.limit ?? getEnv().API_RATE_LIMIT_PER_MINUTE;
        const windowSeconds = rl.windowSeconds ?? 60;
        // Signed in: per admin or per customer (many customers can share one mobile network's IP).
        const who = adminId ?? (customerUserId ? `customer:${customerUserId}` : ipRateLimitKey(ipAddress));
        const key = `${rl.bucket ?? "api"}:${who}`;
        const result =
          rl.store === "db"
            ? await consumeDbRateLimit(key, limit, windowSeconds)
            : consumeMemoryRateLimit(key, limit, windowSeconds);
        assertRateLimit(result);
      }

      const query = parseWith(options.query, searchParamsToObject(request.nextUrl.searchParams), "query parameters");

      let body: unknown = undefined;
      let formData: FormData | undefined;
      let rawBody: string | undefined;
      let rawBytes: Uint8Array | undefined;
      if (options.multipart) {
        const contentType = request.headers.get("content-type") ?? "";
        if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
          throw new UnsupportedMediaTypeError("Content-Type must be multipart/form-data.");
        }
        const bytes = await readBodyBytes(request, options.multipart.maxBytes);
        try {
          formData = await new Response(bytes as BodyInit, { headers: { "content-type": contentType } }).formData();
        } catch {
          throw new ValidationError("The upload could not be read. Please try again.");
        }
      } else if (options.rawBody) {
        rawBytes = await readBodyBytes(request, options.rawBody.maxBytes);
        rawBody = new TextDecoder().decode(rawBytes);
      } else if (options.body) {
        body = parseWith(
          options.body,
          await readJsonBody(request, options.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES),
          "request body",
        );
      }

      let idempotency: IdempotencyContext | undefined;
      if (options.idempotency) {
        const header = request.headers.get(IDEMPOTENCY.headerName);
        if (!header) {
          if (options.idempotency.required !== false) {
            throw new AppError(
              "IDEMPOTENCY_KEY_REQUIRED",
              400,
              "An Idempotency-Key header is required for this request.",
            );
          }
        } else {
          const key = parseWith(idempotencyKeySchema, header, "Idempotency-Key header");
          idempotency = {
            // A customer's keys are theirs alone: one customer can never replay another's stored answer.
            scope: customerUserId
              ? `${options.idempotency.scope}:customer:${customerUserId}`
              : options.idempotency.scope,
            key,
            requestHash: hashRequest(method, path, {
              params,
              body: withoutFields(body, options.idempotency.excludeFromHash),
            }),
          };
        }
      }

      const ctx: ServiceContext = {
        adminId,
        customerId: customer?.customerId ?? null,
        requestId,
        ipAddress,
        userAgent: getUserAgent(request.headers),
      };
      const response = await handler({
        request,
        params: params as z.output<P>,
        query: query as z.output<Q>,
        body: body as z.output<B>,
        formData,
        rawBody,
        rawBytes,
        admin,
        customer,
        ctx,
        idempotency,
        requestId,
      });
      status = response.status;
      response.headers.set("x-request-id", requestId);
      if (!response.headers.has("cache-control")) response.headers.set("cache-control", "no-store");
      return response;
    } catch (caught) {
      const error = mapDatabaseError(caught);
      const answer = (appError: AppError) =>
        options.document && (request.headers.get("accept") ?? "").includes("text/html")
          ? documentErrorResponse(appError, requestId, options.document)
          : errorResponse(appError, requestId);
      if (error instanceof AppError) {
        status = error.status;
        if (status >= 500) logger.error("request failed", { requestId, method, path, error });
        return answer(error);
      }
      status = 500;
      logger.error("unhandled error", { requestId, method, path, adminId, error });
      return answer(new AppError("INTERNAL_ERROR", 500, "Something went wrong. Please try again."));
    } finally {
      logger.info("api request", {
        requestId,
        method,
        path,
        status,
        durationMs: Date.now() - startedAt,
        adminId,
        ...(customerUserId ? { customerUserId } : {}),
      });
    }
  };
}
