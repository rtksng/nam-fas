import type { z } from "zod";

import { type FieldIssue, ValidationError } from "@/lib/errors";

/** Flattens Zod issues into `{ path, message }` pairs (dot paths, e.g. "items.0.quantity"). */
export function toFieldIssues(error: z.ZodError): FieldIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

export function zodToValidationError(error: z.ZodError, message?: string): ValidationError {
  const issues = toFieldIssues(error);
  const first = issues[0];
  return new ValidationError(
    message ?? (first ? (first.path ? `${first.path}: ${first.message}` : first.message) : "Invalid request."),
    issues,
  );
}

/** Parses `input` with `schema`, throwing a ValidationError with field issues on failure. */
export function parseOrThrow<S extends z.ZodType>(schema: S, input: unknown, message?: string): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw zodToValidationError(result.error, message);
  return result.data;
}
