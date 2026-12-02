/**
 * The shop website's calls to its own APIs (`/api/public`, `/api/customer`; client-safe). The same error
 * envelope and `ApiError` as the admin's client (lib/http/client.ts), but a 401 is left to the page,
 * which sends the customer to sign in and back (`signInHref`), and the bot check's token and an
 * idempotency key can travel with a request.
 */
import { IDEMPOTENCY } from "@/config/constants";
import type { PageMeta } from "@/lib/api/pagination";
import { ApiError, type ApiErrorCode } from "@/lib/http/client";

export { ApiError, getErrorMessage } from "@/lib/http/client";

/** The header that carries Cloudflare Turnstile's token (lib/security/turnstile.ts). */
const CAPTCHA_HEADER = "x-captcha-response";

export interface StoreRequestOptions {
  signal?: AbortSignal;
  idempotencyKey?: string;
  /** Cloudflare Turnstile's token, where the server asks for the bot check. */
  captchaToken?: string | null;
}

type Query = Record<string, string | number | boolean | null | undefined>;

const NETWORK_MESSAGE = "Could not reach the shop. Check your internet connection and try again.";
const INVALID_MESSAGE = "The shop sent an unexpected answer. Please try again.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withQuery(path: string, query?: Query): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

/** Our envelope (`{ error: { code, message } }`) or Better Auth's (`{ code, message }`). */
function errorFrom(response: Response, payload: unknown): ApiError {
  const envelope = isRecord(payload) && isRecord(payload.error) ? payload.error : isRecord(payload) ? payload : null;
  const message = envelope && typeof envelope.message === "string" && envelope.message ? envelope.message : null;
  const code = envelope && typeof envelope.code === "string" ? envelope.code : null;
  const fallback: Record<number, string> = {
    401: "Please sign in to continue.",
    404: "That could not be found.",
    413: "That is too large to send.",
    429: "Too many tries. Please wait a moment and try again.",
  };
  return new ApiError({
    status: response.status,
    code: (code ?? (response.status === 401 ? "UNAUTHENTICATED" : "INVALID_RESPONSE")) as ApiErrorCode,
    message: message ?? fallback[response.status] ?? "Something went wrong. Please try again.",
    details: envelope?.details,
    requestId: response.headers.get("x-request-id") ?? undefined,
  });
}

async function request(
  method: string,
  url: string,
  body: BodyInit | undefined,
  json: boolean,
  options: StoreRequestOptions,
) {
  const headers = new Headers({ Accept: "application/json" });
  if (json) headers.set("Content-Type", "application/json");
  if (options.idempotencyKey) headers.set(IDEMPOTENCY.headerName, options.idempotencyKey);
  if (options.captchaToken) headers.set(CAPTCHA_HEADER, options.captchaToken);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body,
      credentials: "same-origin",
      cache: "no-store",
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && (error.name === "AbortError" || error.name === "TimeoutError")) throw error;
    throw new ApiError({ status: 0, code: "NETWORK_ERROR", message: NETWORK_MESSAGE, cause: error });
  }
  let payload: unknown;
  if ((response.headers.get("content-type") ?? "").includes("json")) {
    try {
      payload = await response.json();
    } catch {
      payload = undefined;
    }
  }
  if (!response.ok) throw errorFrom(response, payload);
  return payload;
}

function dataOf<T>(payload: unknown): T {
  if (!isRecord(payload) || !("data" in payload)) {
    throw new ApiError({ status: 200, code: "INVALID_RESPONSE", message: INVALID_MESSAGE });
  }
  return payload.data as T;
}

export async function storeGet<T>(path: string, query?: Query, options: StoreRequestOptions = {}): Promise<T> {
  return dataOf<T>(await request("GET", withQuery(path, query), undefined, false, options));
}

export async function storeGetPage<T>(
  path: string,
  query?: Query,
  options: StoreRequestOptions = {},
): Promise<{ data: T[]; meta: PageMeta }> {
  const payload = await request("GET", withQuery(path, query), undefined, false, options);
  if (!isRecord(payload) || !Array.isArray(payload.data) || !isRecord(payload.meta)) {
    throw new ApiError({ status: 200, code: "INVALID_RESPONSE", message: INVALID_MESSAGE });
  }
  return { data: payload.data as T[], meta: payload.meta as unknown as PageMeta };
}

export async function storeSend<T = unknown>(
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  options: StoreRequestOptions = {},
): Promise<T> {
  const payload = await request(
    method,
    path,
    body === undefined ? undefined : JSON.stringify(body),
    body !== undefined,
    options,
  );
  return payload === undefined ? (undefined as T) : dataOf<T>(payload);
}

/** A multipart form (return requests with photos). */
export async function storeUpload<T>(path: string, form: FormData, options: StoreRequestOptions = {}): Promise<T> {
  return dataOf<T>(await request("POST", path, form, false, options));
}

/** Better Auth's endpoints under `/api/customer/auth` answer with their own shapes (no `data`). */
export async function authPost<T = unknown>(
  path: string,
  body: unknown,
  options: StoreRequestOptions = {},
): Promise<T> {
  return (await request("POST", `/api/customer/auth${path}`, JSON.stringify(body), true, options)) as T;
}

/** True when the customer must sign in (again) first. */
export function needsSignIn(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/** The sign-in page, coming back to `next` (a path on this site) afterwards. */
export function signInHref(next: string): string {
  return `/sign-in?next=${encodeURIComponent(next)}`;
}
