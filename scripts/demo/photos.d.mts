/** Types of photos.mjs (the demo catalogue's photos). */

/** The compressed copies kept in the repository (scripts/demo/photos). */
export const KEPT_PHOTOS_DIR: string;

/** The home page banners' photos: the same names as BANNERS in load-demo.ts. */
export const BANNER_PHOTOS: readonly string[];

/** Every photo name the loader looks for, without the extension, sorted. */
export function demoPhotoNames(): string[];
