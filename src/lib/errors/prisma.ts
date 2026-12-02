import "server-only";

import { Prisma } from "@/generated/prisma/client";

import { AppError, BusinessRuleError, ConflictError, NotFoundError } from "./index";

/** PostgreSQL SQLSTATE codes raised by our CHECK constraints and triggers. */
const PG_CHECK_VIOLATION = "23514";
const PG_IMMUTABLE = "55000";
const PG_FOREIGN_KEY_VIOLATION = "23503";
const PG_UNIQUE_VIOLATION = "23505";
const PG_SERIALIZATION_FAILURE = "40001";
const PG_DEADLOCK = "40P01";

function collectText(error: unknown): string {
  if (!error || typeof error !== "object") return String(error ?? "");
  const parts: string[] = [];
  const record = error as Record<string, unknown>;
  if (typeof record.message === "string") parts.push(record.message);
  if (record.meta) parts.push(JSON.stringify(record.meta));
  if (record.cause) parts.push(collectText(record.cause));
  return parts.join(" ");
}

/** A PostgreSQL SQLSTATE (5 characters), never one of Prisma's own codes (P1000–P6999). */
function sqlState(value: unknown): string | undefined {
  return typeof value === "string" && /^[0-9A-Z]{5}$/.test(value) && !/^P[1-9]\d{3}$/.test(value) ? value : undefined;
}

/**
 * Extracts a PostgreSQL SQLSTATE from Prisma / driver-adapter / pg errors, if present. The structured
 * fields come first: Prisma's message quotes the source code around the failing call, so a number
 * anywhere in its text proves nothing. Only Prisma's own "Code: `…`" phrase is read from the text.
 */
export function getPgCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const record = error as Record<string, unknown>;
  const meta = record.meta as Record<string, unknown> | undefined;
  const driverError = meta?.driverAdapterError as Record<string, unknown> | undefined;
  const cause = driverError?.cause as Record<string, unknown> | undefined;
  const structured =
    sqlState(cause?.originalCode) ??
    sqlState(cause?.code) ??
    sqlState(meta?.code) ??
    sqlState(record.code) ??
    (record.cause ? getPgCode(record.cause) : undefined);
  if (structured) return structured;
  return sqlState(/\bCode: `([0-9A-Z]{5})`/.exec(collectText(error))?.[1]);
}

/** Unique-constraint target fields (best effort across Prisma/adapter versions). */
export function getUniqueTarget(error: unknown): string[] {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return [];
  const meta = error.meta as Record<string, unknown> | undefined;
  const target = meta?.target;
  if (Array.isArray(target)) return target.map(String);
  if (typeof target === "string") return [target];
  const driverError = meta?.driverAdapterError as Record<string, unknown> | undefined;
  const cause = driverError?.cause as Record<string, unknown> | undefined;
  const constraint = cause?.constraint as Record<string, unknown> | undefined;
  if (constraint && Array.isArray(constraint.fields)) return constraint.fields.map(String);
  if (constraint && typeof constraint.index === "string") return [constraint.index];
  return [];
}

export function isUniqueViolation(error: unknown, field?: string): boolean {
  const isUnique =
    (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") ||
    getPgCode(error) === PG_UNIQUE_VIOLATION;
  if (!isUnique) return false;
  if (!field) return true;
  const target = getUniqueTarget(error);
  return target.length === 0 ? collectText(error).includes(field) : target.some((t) => t.includes(field));
}

export function isRecordNotFound(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025";
}

export function isRetryableTransactionError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034") return true;
  const code = getPgCode(error);
  return code === PG_SERIALIZATION_FAILURE || code === PG_DEADLOCK;
}

/**
 * Converts known database errors into safe AppErrors. Unknown errors are returned unchanged so the
 * caller can log them and respond with 500.
 */
export function mapDatabaseError(error: unknown): unknown {
  if (error instanceof AppError) return error;

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    switch (error.code) {
      case "P2002": {
        const target = getUniqueTarget(error);
        const fields = target.length ? ` (${target.join(", ")})` : "";
        return new ConflictError(`A record with the same unique value already exists${fields}.`, {
          details: { fields: target },
          cause: error,
        });
      }
      case "P2025":
        return new NotFoundError("Record", { cause: error });
      case "P2003":
        return new ConflictError("This record is referenced by other data and cannot be changed this way.", {
          cause: error,
        });
      case "P2034":
        return new ConflictError("The data was changed by another request. Please retry.", { cause: error });
      case "P2028":
        return new AppError("INTERNAL_ERROR", 503, "The server is busy. Please try again in a moment.", {
          cause: error,
        });
      default:
        break;
    }
  }

  const pgCode = getPgCode(error);
  if (pgCode === PG_CHECK_VIOLATION) {
    return new BusinessRuleError("The change violates a data integrity rule.", { cause: error });
  }
  if (pgCode === PG_IMMUTABLE) {
    return new BusinessRuleError("This record is immutable and cannot be modified.", { cause: error });
  }
  if (pgCode === PG_FOREIGN_KEY_VIOLATION) {
    return new ConflictError("This record is referenced by other data and cannot be changed this way.", {
      cause: error,
    });
  }
  if (pgCode === PG_UNIQUE_VIOLATION) {
    return new ConflictError("A record with the same unique value already exists.", { cause: error });
  }
  if (pgCode === PG_SERIALIZATION_FAILURE || pgCode === PG_DEADLOCK) {
    return new ConflictError("The data was changed by another request. Please retry.", { cause: error });
  }
  return error;
}
