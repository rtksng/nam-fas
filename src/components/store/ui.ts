/**
 * The shop's shared styles (class names), so every page draws buttons, links and labels alike: square
 * maroon buttons, underlined maroon text links, small brass labels.
 */

/** The main action: the shop's maroon, square, the paper colour for its words. */
export const buttonPrimary =
  "inline-flex h-12 items-center justify-center gap-2 bg-store-maroon px-7 text-sm font-medium tracking-[0.04em] text-store-paper transition-colors hover:bg-store-maroon-deep focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon disabled:pointer-events-none disabled:opacity-50";

/** A second action beside the main one: a maroon outline. */
export const buttonSecondary =
  "inline-flex h-12 items-center justify-center gap-2 border border-store-maroon px-7 text-sm font-medium tracking-[0.04em] text-store-maroon transition-colors hover:bg-store-maroon hover:text-store-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-maroon disabled:pointer-events-none disabled:opacity-50";

/** An action on a dark section. */
export const buttonOnDark =
  "inline-flex h-12 items-center justify-center gap-2 border border-store-paper/70 px-7 text-sm font-medium tracking-[0.04em] text-store-paper transition-colors hover:border-store-paper hover:bg-store-paper hover:text-store-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-store-brass";

/** A link in running text or under a section: underlined, the underline firming up on hover. */
export const textLink =
  "inline-flex items-center gap-1.5 text-sm font-medium text-store-maroon underline decoration-store-maroon/40 decoration-1 underline-offset-[6px] transition-[text-decoration-color] hover:decoration-store-maroon focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-store-maroon";

/** A small label above a title ("The weaves"): brass, spaced capitals. */
export const eyebrow = "text-[0.7rem] font-medium tracking-[0.2em] text-store-brass-ink uppercase";

/** The same label on a dark section: the lighter brass (4.7:1 on ink; the darker one would not show). */
export const eyebrowOnDark = "text-[0.7rem] font-medium tracking-[0.2em] text-store-brass uppercase";
