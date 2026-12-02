/**
 * Home banner input validation (client-safe: used by the API handlers and the admin form).
 */
import { z } from "zod";

import { idSchema, nullableText, requiredText } from "@/lib/validation/common";

import { DEFAULT_BANNER_BUTTON_LABEL, HOME_BANNER_LIMITS, isShopPath } from "./home-banners.rules";

const titleSchema = requiredText(HOME_BANNER_LIMITS.titleMaxLength, "Title");
const subtitleSchema = nullableText(HOME_BANNER_LIMITS.subtitleMaxLength);
const buttonLabelSchema = requiredText(HOME_BANNER_LIMITS.buttonLabelMaxLength, "Button text");

/** A page of the shop: starts with "/" (e.g. /sarees or /category/bridal-sarees). */
const linkUrlSchema = z
  .string({ error: "Choose the page the banner opens." })
  .trim()
  .min(1, { error: "Choose the page the banner opens." })
  .max(HOME_BANNER_LIMITS.linkMaxLength, {
    error: `The link must be at most ${HOME_BANNER_LIMITS.linkMaxLength} characters.`,
  })
  .refine(isShopPath, {
    error: "Use a page of this shop, starting with / (for example /sarees or /category/bridal-sarees).",
  });

/** Storage key returned by POST /uploads (purpose "banner"); the service checks the file. */
const imageKeySchema = z
  .string({ error: "Upload a picture for the banner." })
  .trim()
  .min(1, { error: "Upload a picture for the banner." })
  .max(HOME_BANNER_LIMITS.imageKeyMaxLength, { error: "Image key is too long." });

const isActiveSchema = z.boolean({ error: "Shown must be true or false." });

/** POST /home-banners (added at the end of the slideshow). */
export const createHomeBannerSchema = z.object({
  title: titleSchema,
  subtitle: subtitleSchema,
  imageKey: imageKeySchema,
  linkUrl: linkUrlSchema,
  buttonLabel: buttonLabelSchema.default(DEFAULT_BANNER_BUTTON_LABEL),
  isActive: isActiveSchema.default(true),
});

/** PATCH /home-banners/{id}: any of the create fields. */
export const updateHomeBannerSchema = z.object({
  title: titleSchema.optional(),
  subtitle: subtitleSchema,
  imageKey: imageKeySchema.optional(),
  linkUrl: linkUrlSchema.optional(),
  buttonLabel: buttonLabelSchema.optional(),
  isActive: isActiveSchema.optional(),
});

/** PUT /home-banners/order: every banner id, in the new order (first = first slide). */
export const reorderHomeBannersSchema = z.object({
  ids: z
    .array(idSchema, { error: "ids must be a list of banner ids." })
    .max(HOME_BANNER_LIMITS.maxBanners, { error: `There are at most ${HOME_BANNER_LIMITS.maxBanners} banners.` }),
});

export const homeBannerParamsSchema = z.object({ id: idSchema });

export type CreateHomeBannerInput = z.input<typeof createHomeBannerSchema>;
export type CreateHomeBanner = z.output<typeof createHomeBannerSchema>;
export type UpdateHomeBannerInput = z.input<typeof updateHomeBannerSchema>;
export type UpdateHomeBanner = z.output<typeof updateHomeBannerSchema>;
export type ReorderHomeBanners = z.output<typeof reorderHomeBannersSchema>;
