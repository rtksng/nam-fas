/**
 * URL slug helpers (client-safe).
 */

/** "Banarasi Silk Saree – Red!" → "banarasi-silk-saree-red" */
export function slugify(input: string, maxLength = 120): string {
  const slug = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replace(/-+$/g, "");
  return slug || "item";
}

/**
 * Returns `base`, or `base-2`, `base-3`, … — the first candidate for which `isTaken` is false.
 * Callers must still handle a unique-constraint race (two requests picking the same candidate).
 */
export async function uniqueSlug(
  base: string,
  isTaken: (candidate: string) => Promise<boolean>,
  maxLength = 120,
): Promise<string> {
  const root = slugify(base, maxLength - 6);
  if (!(await isTaken(root))) return root;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${root}-${suffix}`;
    if (!(await isTaken(candidate))) return candidate;
  }
  return `${root}-${Date.now().toString(36)}`;
}
