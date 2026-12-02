/**
 * Phone number normalization to E.164 without heavy dependencies. Client-safe.
 *
 * Indian numbers (the default) are accepted as 10-digit mobiles starting 6–9, optionally prefixed by
 * 0, 91 or +91, with spaces/dashes/brackets. International numbers must start with "+" or "00".
 */

const INDIA_MOBILE = /^[6-9][0-9]{9}$/;

export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/[^0-9+()\-.\s]/.test(trimmed)) return null;

  const hasPlus = trimmed.startsWith("+");
  let digits = trimmed.replace(/\D/g, "");
  if (!digits) return null;

  if (!hasPlus && digits.startsWith("00")) {
    digits = digits.slice(2);
    return isPlausibleInternational(digits) ? normalizeInternational(digits) : null;
  }

  if (hasPlus) {
    return isPlausibleInternational(digits) ? normalizeInternational(digits) : null;
  }

  // No country code: assume India.
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  return INDIA_MOBILE.test(digits) ? `+91${digits}` : null;
}

function isPlausibleInternational(digits: string): boolean {
  return /^[1-9][0-9]{7,14}$/.test(digits);
}

function normalizeInternational(digits: string): string | null {
  if (digits.startsWith("91")) {
    const national = digits.slice(2);
    return INDIA_MOBILE.test(national) ? `+91${national}` : null;
  }
  return `+${digits}`;
}

/** "+919876543210" → "+91 98765 43210" for display. */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return "—";
  const india = /^\+91([6-9][0-9]{4})([0-9]{5})$/.exec(e164);
  if (india) return `+91 ${india[1]} ${india[2]}`;
  return e164;
}
