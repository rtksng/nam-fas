/**
 * Home banner form ↔ API mapping (pure, client-safe). Create and edit share `createHomeBannerSchema`;
 * an edit sends only what changed (an unchanged picture is left out: the server would check it again).
 */
import { DEFAULT_BANNER_BUTTON_LABEL } from "@/modules/home-banners/home-banners.rules";
import type {
  CreateHomeBanner,
  CreateHomeBannerInput,
  UpdateHomeBannerInput,
} from "@/modules/home-banners/home-banners.schemas";
import type { HomeBannerDto } from "@/modules/home-banners/home-banners.types";

export type BannerFormInput = CreateHomeBannerInput;
export type BannerFormValues = CreateHomeBanner;

export function emptyBannerFormValues(): BannerFormInput {
  return {
    title: "",
    subtitle: "",
    imageKey: "",
    linkUrl: "/sarees",
    buttonLabel: DEFAULT_BANNER_BUTTON_LABEL,
    isActive: true,
  };
}

export function bannerToFormValues(banner: HomeBannerDto): BannerFormInput {
  return {
    title: banner.title,
    subtitle: banner.subtitle ?? "",
    imageKey: banner.imageKey,
    linkUrl: banner.linkUrl,
    buttonLabel: banner.buttonLabel,
    isActive: banner.isActive,
  };
}

export function toCreateBannerPayload(values: BannerFormValues): CreateHomeBannerInput {
  return {
    title: values.title,
    subtitle: values.subtitle ?? null,
    imageKey: values.imageKey,
    linkUrl: values.linkUrl,
    buttonLabel: values.buttonLabel,
    isActive: values.isActive,
  };
}

export function toUpdateBannerPayload(values: BannerFormValues, current: HomeBannerDto): UpdateHomeBannerInput {
  return {
    title: values.title,
    subtitle: values.subtitle ?? null,
    ...(values.imageKey === current.imageKey ? {} : { imageKey: values.imageKey }),
    linkUrl: values.linkUrl,
    buttonLabel: values.buttonLabel,
    isActive: values.isActive,
  };
}

/** The shop pages a banner can open with one click (the categories are added from the shop's list). */
export const QUICK_LINKS: { label: string; href: string }[] = [
  { label: "All sarees", href: "/sarees" },
  { label: "New arrivals", href: "/sarees?sort=newest" },
  { label: "The heirloom edit", href: "/sarees?featured=1" },
  { label: "Wedding sarees", href: "/sarees?occasion=Wedding" },
  { label: "Under ₹2,000", href: "/sarees?max=1999" },
];

/** The new order when a banner moves one place up (-1) or down (+1); null when it cannot move. */
export function movedOrder(ids: readonly string[], id: string, step: -1 | 1): string[] | null {
  const from = ids.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  const next = [...ids];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}
