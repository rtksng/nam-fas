/**
 * Browser HTTP client for the admin REST API (client-safe: no server-only imports).
 *
 * - Paths are relative to `/api/v1` ("/products" → "/api/v1/products"); paths that already start with
 *   "/api/" are used as-is.
 * - Successful responses are unwrapped from the `{ data }` / `{ data, meta }` envelope.
 * - Failures throw `ApiError` (error envelope, unexpected responses, network errors). Aborted requests
 *   rethrow the original AbortError so TanStack Query can treat them as cancellations.
 * - A 401 response sends the browser to the login page with a callback to the current admin page.
 */
import type { FieldValues, Path, UseFormSetError } from "react-hook-form";

import { IDEMPOTENCY, ROUTES } from "@/config/constants";
import type { PageMeta } from "@/lib/api/pagination";
import type { ErrorCode } from "@/lib/errors";

import { buildLoginUrl } from "./callback-url";

export type { PageMeta } from "@/lib/api/pagination";

export const API_BASE_PATH = "/api/v1";

/** Server error codes plus the client-only ones. */
export type ApiErrorCode = ErrorCode | "NETWORK_ERROR" | "INVALID_RESPONSE";

export interface ApiFieldIssue {
  path: string;
  message: string;
}

export interface ApiErrorInit {
  status: number;
  code: ApiErrorCode;
  message: string;
  details?: unknown;
  requestId?: string;
  cause?: unknown;
}

/** Error thrown by every API helper. `status` is 0 for network failures. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;
  readonly requestId?: string;

  constructor(init: ApiErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.requestId = init.requestId;
  }
}

export function isApiError(error: unknown, code?: ApiErrorCode): error is ApiError {
  return error instanceof ApiError && (code === undefined || error.code === code);
}

// ───────────────────────────── URLs ─────────────────────────────

export type QueryPrimitive = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryPrimitive | readonly QueryPrimitive[]>;

/** Query string from an object; `undefined`, `null` and "" values are omitted. */
export function toSearchParams(query?: QueryParams): URLSearchParams {
  const params = new URLSearchParams();
  if (!query) return params;
  const isSet = (value: QueryPrimitive): value is string | number | boolean =>
    value !== undefined && value !== null && value !== "";
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) {
      for (const item of value as readonly QueryPrimitive[]) if (isSet(item)) params.append(key, String(item));
    } else if (isSet(value as QueryPrimitive)) {
      params.set(key, String(value));
    }
  }
  return params;
}

/** Absolute-path URL for an API endpoint: apiUrl("/orders", { page: 2 }) → "/api/v1/orders?page=2". */
export function apiUrl(path: string, query?: QueryParams): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  const base = normalized.startsWith("/api/") ? normalized : `${API_BASE_PATH}${normalized}`;
  const search = toSearchParams(query).toString();
  if (!search) return base;
  return `${base}${base.includes("?") ? "&" : "?"}${search}`;
}

// ───────────────────────────── Requests ─────────────────────────────

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface SendOptions extends RequestOptions {
  /** Sent as the `Idempotency-Key` header (required by the 🔁 endpoints in docs/api.md). */
  idempotencyKey?: string;
}

export type SendMethod = "POST" | "PUT" | "PATCH" | "DELETE";

const NETWORK_MESSAGE = "Could not reach the server. Check your internet connection and try again.";
const INVALID_RESPONSE_MESSAGE = "The server sent an unexpected response. Please try again.";
const SESSION_EXPIRED_MESSAGE = "Your session has expired. Please sign in again.";

/** Fallback messages for error responses without our error envelope (proxies, crashes). */
function fallbackError(status: number): { code: ApiErrorCode; message: string } {
  switch (status) {
    case 400:
      return { code: "VALIDATION_ERROR", message: "The request contains invalid data." };
    case 401:
      return { code: "UNAUTHENTICATED", message: SESSION_EXPIRED_MESSAGE };
    case 403:
      return { code: "FORBIDDEN", message: "This request is not allowed." };
    case 404:
      return { code: "NOT_FOUND", message: "The requested item was not found." };
    case 409:
      return { code: "CONFLICT", message: "This change conflicts with the current data. Refresh and try again." };
    case 413:
      return { code: "PAYLOAD_TOO_LARGE", message: "The upload is too large." };
    case 415:
      return { code: "UNSUPPORTED_MEDIA_TYPE", message: "This file type is not supported." };
    case 422:
      return { code: "BUSINESS_RULE_VIOLATION", message: "This change is not allowed." };
    case 429:
      return { code: "RATE_LIMITED", message: "Too many requests. Please wait a moment and try again." };
    case 502:
    case 503:
    case 504:
      return {
        code: "PROVIDER_UNAVAILABLE",
        message: "The service is temporarily unavailable. Please try again shortly.",
      };
    default:
      return status >= 500
        ? { code: "INTERNAL_ERROR", message: "Something went wrong on the server. Please try again." }
        : { code: "INVALID_RESPONSE", message: INVALID_RESPONSE_MESSAGE };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    ((error as { name?: unknown }).name === "AbortError" || (error as { name?: unknown }).name === "TimeoutError")
  );
}

let redirectingToLogin = false;

/** Sends the browser to the login page (once), remembering the current admin page. */
function redirectToLogin(): void {
  if (typeof window === "undefined" || redirectingToLogin) return;
  const { pathname, search } = window.location;
  if (pathname === ROUTES.login || pathname.startsWith(`${ROUTES.login}/`)) return;
  redirectingToLogin = true;
  window.location.assign(buildLoginUrl(`${pathname}${search}`, { reason: "expired" }));
}

/** @internal Test hook: allows another 401 redirect after `redirectToLogin` ran. */
export function resetLoginRedirectForTests(): void {
  redirectingToLogin = false;
}

async function readJson(response: Response): Promise<{ ok: true; value: unknown } | { ok: false }> {
  if (response.status === 204 || response.status === 205) return { ok: true, value: undefined };
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("json")) return { ok: false };
  try {
    return { ok: true, value: (await response.json()) as unknown };
  } catch (error) {
    if (isAbortError(error)) throw error;
    return { ok: false };
  }
}

function errorFromResponse(response: Response, payload: unknown): ApiError {
  const requestIdHeader = response.headers.get("x-request-id") ?? undefined;
  const envelope = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
  if (envelope && typeof envelope.code === "string" && typeof envelope.message === "string") {
    return new ApiError({
      status: response.status,
      code: envelope.code as ApiErrorCode,
      message: envelope.message,
      details: envelope.details,
      requestId: typeof envelope.requestId === "string" ? envelope.requestId : requestIdHeader,
    });
  }
  const fallback = fallbackError(response.status);
  return new ApiError({ status: response.status, ...fallback, requestId: requestIdHeader });
}

async function request(
  method: string,
  url: string,
  init: { body?: BodyInit; json?: boolean } & SendOptions,
): Promise<unknown> {
  const headers = new Headers({ Accept: "application/json" });
  if (init.json) headers.set("Content-Type", "application/json");
  if (init.idempotencyKey) headers.set(IDEMPOTENCY.headerName, init.idempotencyKey);

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: init.body,
      credentials: "same-origin",
      cache: "no-store",
      signal: init.signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new ApiError({ status: 0, code: "NETWORK_ERROR", message: NETWORK_MESSAGE, cause: error });
  }

  const parsed = await readJson(response);
  if (!response.ok) {
    const error = errorFromResponse(response, parsed.ok ? parsed.value : undefined);
    if (response.status === 401) redirectToLogin();
    throw error;
  }
  if (!parsed.ok) {
    throw new ApiError({
      status: response.status,
      code: "INVALID_RESPONSE",
      message: INVALID_RESPONSE_MESSAGE,
      requestId: response.headers.get("x-request-id") ?? undefined,
    });
  }
  return parsed.value;
}

function invalidResponse(): ApiError {
  return new ApiError({ status: 200, code: "INVALID_RESPONSE", message: INVALID_RESPONSE_MESSAGE });
}

function unwrapData<T>(payload: unknown): T {
  if (!isRecord(payload) || !("data" in payload)) throw invalidResponse();
  return payload.data as T;
}

/** GET an endpoint and return its `data`. */
export async function apiGet<T>(path: string, query?: QueryParams, options: RequestOptions = {}): Promise<T> {
  return unwrapData<T>(await request("GET", apiUrl(path, query), options));
}

/** GET a paginated list endpoint: `{ data: T[], meta: { page, pageSize, total, totalPages } }`. */
export async function apiGetPage<T>(
  path: string,
  query?: QueryParams,
  options: RequestOptions = {},
): Promise<{ data: T[]; meta: PageMeta }> {
  const payload = await request("GET", apiUrl(path, query), options);
  if (!isRecord(payload) || !Array.isArray(payload.data) || !isRecord(payload.meta)) throw invalidResponse();
  return { data: payload.data as T[], meta: payload.meta as unknown as PageMeta };
}

/**
 * POST/PUT/PATCH/DELETE with a JSON body; returns the response `data` (undefined for 204 responses).
 * Pass `idempotencyKey` (from `useIdempotencyKey()`) for the critical POSTs.
 */
export async function apiSend<T = unknown>(
  method: SendMethod,
  path: string,
  body?: unknown,
  options: SendOptions = {},
): Promise<T> {
  const hasBody = body !== undefined;
  const payload = await request(method, apiUrl(path), {
    ...options,
    json: hasBody,
    body: hasBody ? JSON.stringify(body) : undefined,
  });
  if (payload === undefined) return undefined as T;
  return unwrapData<T>(payload);
}

/** Multipart upload (e.g. `POST /uploads` with `file` + `purpose`); returns the response `data`. */
export async function apiUpload<T>(path: string, formData: FormData, options: RequestOptions = {}): Promise<T> {
  return unwrapData<T>(await request("POST", apiUrl(path), { ...options, body: formData }));
}

// ───────────────────────────── Error helpers ─────────────────────────────

const DEFAULT_ERROR_MESSAGE = "Something went wrong. Please try again.";

/**
 * A message that is safe to show in a toast. API errors carry friendly server messages; unexpected
 * JavaScript errors (TypeError, …) are replaced by the fallback so internals never reach the user.
 */
export function getErrorMessage(error: unknown, fallback: string = DEFAULT_ERROR_MESSAGE): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (typeof error === "string" && error.trim()) return error;
  if (error instanceof Error && error.name === "Error" && error.message.trim()) return error.message;
  return fallback;
}

/** Field issues from a validation error (`details.issues: [{ path, message }]`), or []. */
export function fieldErrorsFromApiError(error: unknown): ApiFieldIssue[] {
  if (!(error instanceof ApiError) || !isRecord(error.details)) return [];
  const issues = error.details.issues;
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((issue): ApiFieldIssue[] =>
    isRecord(issue) && typeof issue.path === "string" && typeof issue.message === "string"
      ? [{ path: issue.path, message: issue.message }]
      : [],
  );
}

export interface ApplyFieldErrorsOptions {
  /**
   * Maps an API issue path ("shippingAddress.pincode", "items.0.quantity") to a form field name.
   * Return null when the form has no such field: the message is then shown as a form-level error.
   * Default: the API path is used unchanged (forms mirror the API body).
   */
  mapPath?: (apiPath: string) => string | null;
  /** Focus the first field with an error (default true). */
  focus?: boolean;
}

/**
 * Applies server-side field issues to a React Hook Form instance (`form.setError` per field). Issues
 * without a path become `errors.root.server` (shown by `<FormErrorSummary>`). Returns true when at
 * least one issue was applied — callers usually skip the error toast in that case.
 */
export function applyApiFieldErrors<TFieldValues extends FieldValues>(
  form: { setError: UseFormSetError<TFieldValues> },
  error: unknown,
  options: ApplyFieldErrorsOptions = {},
): boolean {
  const issues = fieldErrorsFromApiError(error);
  if (issues.length === 0) return false;
  const { mapPath = (path: string) => path, focus = true } = options;
  let applied = false;
  const formLevel: string[] = [];
  for (const issue of issues) {
    const name = issue.path ? mapPath(issue.path) : null;
    if (!name) {
      formLevel.push(issue.message);
      continue;
    }
    form.setError(
      name as Path<TFieldValues>,
      { type: "server", message: issue.message },
      { shouldFocus: focus && !applied },
    );
    applied = true;
  }
  if (formLevel.length > 0) {
    form.setError("root.server", { type: "server", message: formLevel.join(" ") });
    applied = true;
  }
  return applied;
}
