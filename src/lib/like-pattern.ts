/**
 * LIKE / ILIKE helpers (pure, client-safe). PostgreSQL's default LIKE escape character is the
 * backslash, and Prisma passes `contains` / `startsWith` values to LIKE unescaped — so `%` and `_` in
 * user input would act as wildcards (searching "%" would match everything). Escape before matching.
 */

/** Escapes `\`, `%` and `_` so the text matches literally in LIKE / ILIKE (default escape `\`). */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** `%term%` for raw-SQL ILIKE "contains" matches, with the term escaped. */
export function containsLikePattern(term: string): string {
  return `%${escapeLikePattern(term)}%`;
}
