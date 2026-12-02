import "server-only";

/**
 * Minimal structured logger: one JSON object per line on stdout/stderr, with recursive redaction of
 * secrets. Never log request bodies, passwords, tokens, credentials or customer PII.
 */

type Level = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE_KEY =
  /pass(word)?|secret|token|authorization|cookie|api[-_]?key|credential|signature|session|otp|pin$/i;
const MAX_DEPTH = 6;
const MAX_STRING = 2_000;

export type LogContext = Record<string, unknown>;

function currentLevel(): Level {
  const value = (process.env.LOG_LEVEL ?? "").toLowerCase();
  return value === "debug" || value === "info" || value === "warn" || value === "error"
    ? value
    : process.env.NODE_ENV === "test"
      ? "warn"
      : "info";
}

export function redact(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
  if (typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return serializeError(value, depth, seen);
  if (seen.has(value)) return "[Circular]";
  if (depth >= MAX_DEPTH) return "[Truncated]";
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redact(item, depth + 1, seen));
  const output: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    output[key] = SENSITIVE_KEY.test(key) ? "[REDACTED]" : redact(inner, depth + 1, seen);
  }
  return output;
}

function serializeError(error: Error, depth: number, seen: WeakSet<object>): Record<string, unknown> {
  const output: Record<string, unknown> = { name: error.name, message: error.message };
  const record = error as unknown as Record<string, unknown>;
  if (typeof record.code === "string") output.code = record.code;
  if (process.env.NODE_ENV !== "production" && error.stack) output.stack = error.stack;
  if (error.cause !== undefined && depth < MAX_DEPTH) output.cause = redact(error.cause, depth + 1, seen);
  return output;
}

function write(level: Level, message: string, context?: LogContext): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[currentLevel()]) return;
  const entry = {
    level,
    time: new Date().toISOString(),
    msg: message,
    ...(context ? (redact(context) as Record<string, unknown>) : {}),
  };
  const line = JSON.stringify(entry);
  if (level === "error" || level === "warn") {
    console.error(line);
  } else {
    // eslint-disable-next-line no-console -- the logger is the single sanctioned stdout writer
    console.log(line);
  }
}

export interface Logger {
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  child(bindings: LogContext): Logger;
}

function createLogger(bindings: LogContext = {}): Logger {
  const merge = (context?: LogContext) => (context ? { ...bindings, ...context } : bindings);
  return {
    debug: (message, context) => write("debug", message, merge(context)),
    info: (message, context) => write("info", message, merge(context)),
    warn: (message, context) => write("warn", message, merge(context)),
    error: (message, context) => write("error", message, merge(context)),
    child: (childBindings) => createLogger({ ...bindings, ...childBindings }),
  };
}

export const logger = createLogger();

/** Masks a phone number for logs: +91******3210. */
export function maskPhone(phone: string | null | undefined): string | undefined {
  if (!phone) return undefined;
  return phone.length <= 4
    ? "****"
    : `${phone.slice(0, 3)}${"*".repeat(Math.max(0, phone.length - 7))}${phone.slice(-4)}`;
}
