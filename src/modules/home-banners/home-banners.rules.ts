/**
 * Home page banners (pure, client-safe): the slideshow at the top of the shop's home page.
 */

export const HOME_BANNER_LIMITS = {
  /** Banners in all (active and hidden): a slideshow of more is rarely seen to the end. */
  maxBanners: 8,
  titleMaxLength: 80,
  subtitleMaxLength: 160,
  buttonLabelMaxLength: 30,
  linkMaxLength: 300,
  imageKeyMaxLength: 512,
} as const;

export const DEFAULT_BANNER_BUTTON_LABEL = "Shop now";

/**
 * A banner opens a page of the shop itself: a path such as `/sarees?occasion=Wedding` or
 * `/category/bridal-sarees`. Never another site (`https://…`, `//host`), never a backslash.
 */
const SHOP_PATH = /^\/(?![/\\])[A-Za-z0-9\-._~/?=&%+,:@!*'()]*$/;

export function isShopPath(value: string): boolean {
  return value.length <= HOME_BANNER_LIMITS.linkMaxLength && SHOP_PATH.test(value);
}

/** The order positions given to banners listed in their new order (gaps leave room for later moves). */
export function sortOrdersFor(count: number): number[] {
  return Array.from({ length: count }, (_, index) => (index + 1) * 10);
}

/** True when `candidate` holds exactly the ids of `expected`, each once (in any order). */
export function isSameIdSet(expected: readonly string[], candidate: readonly string[]): boolean {
  if (expected.length !== candidate.length) return false;
  const wanted = new Set(expected);
  return new Set(candidate).size === candidate.length && candidate.every((id) => wanted.has(id));
}
