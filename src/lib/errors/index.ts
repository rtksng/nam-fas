/**
 * Application error hierarchy. Services throw these; `apiHandler` converts them into the standard
 * error envelope. Messages must be safe to show to the admin (no SQL, secrets or stack traces).
 * Client-safe: contains no server-only imports.
 */

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "INVALID_STATE_TRANSITION"
  | "INSUFFICIENT_STOCK"
  | "DUPLICATE_CUSTOMER"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "BUSINESS_RULE_VIOLATION"
  | "IDEMPOTENCY_KEY_REUSED"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "RATE_LIMITED"
  | "PROVIDER_ERROR"
  | "PROVIDER_UNAVAILABLE"
  | "INTERNAL_ERROR";

export interface AppErrorOptions {
  details?: unknown;
  cause?: unknown;
  /** Extra response headers (e.g. Retry-After). */
  headers?: Record<string, string>;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;
  readonly headers?: Record<string, string>;

  constructor(code: ErrorCode, status: number, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.details = options.details;
    this.headers = options.headers;
  }
}

export interface FieldIssue {
  path: string;
  message: string;
}

export class ValidationError extends AppError {
  constructor(message = "The request contains invalid data.", issues?: FieldIssue[], options: AppErrorOptions = {}) {
    super("VALIDATION_ERROR", 400, message, { ...options, details: issues ? { issues } : options.details });
  }
}

export class UnauthenticatedError extends AppError {
  constructor(message = "Please sign in to continue.") {
    super("UNAUTHENTICATED", 401, message);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "This request is not allowed.") {
    super("FORBIDDEN", 403, message);
  }
}

export class NotFoundError extends AppError {
  constructor(entity = "Resource", options: AppErrorOptions = {}) {
    super("NOT_FOUND", 404, `${entity} not found.`, options);
  }
}

export class ConflictError extends AppError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super("CONFLICT", 409, message, options);
  }
}

export class InvalidStateTransitionError extends AppError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super("INVALID_STATE_TRANSITION", 409, message, options);
  }
}

export interface StockShortage {
  variantId: string;
  sku?: string;
  name?: string;
  requested: number;
  available: number;
}

export class InsufficientStockError extends AppError {
  constructor(shortages: StockShortage[], message?: string) {
    const first = shortages[0];
    super(
      "INSUFFICIENT_STOCK",
      409,
      message ??
        (first
          ? `Not enough stock for ${first.name ?? first.sku ?? "an item"}: requested ${first.requested}, available ${first.available}.`
          : "Not enough stock."),
      { details: { shortages } },
    );
  }
}

export class BusinessRuleError extends AppError {
  constructor(message: string, options: AppErrorOptions = {}) {
    super("BUSINESS_RULE_VIOLATION", 422, message, options);
  }
}

export class PayloadTooLargeError extends AppError {
  constructor(message = "The uploaded file is too large.") {
    super("PAYLOAD_TOO_LARGE", 413, message);
  }
}

export class UnsupportedMediaTypeError extends AppError {
  constructor(message = "Unsupported file type.") {
    super("UNSUPPORTED_MEDIA_TYPE", 415, message);
  }
}

export class RateLimitError extends AppError {
  constructor(retryAfterSeconds: number, message = "Too many requests. Please try again later.") {
    super("RATE_LIMITED", 429, message, {
      details: { retryAfterSeconds },
      headers: { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds))) },
    });
  }
}

export class ProviderError extends AppError {
  constructor(message: string, options: AppErrorOptions & { unavailable?: boolean } = {}) {
    super(
      options.unavailable ? "PROVIDER_UNAVAILABLE" : "PROVIDER_ERROR",
      options.unavailable ? 503 : 502,
      message,
      options,
    );
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
