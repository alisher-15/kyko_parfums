// A promotion's title as the shop shows it. A finished banner has its text on the picture, so the
// owner may type only a dot («.») as its title; a title with no letter or digit is no title, and
// the screens say «Акция» instead of «.» (a screen reader would read «точка»). The site has the
// same rule (frontend/src/lib/promotion-title.ts). No imports: the unit tests load this file with
// plain Node.

/** Whether a title has something to read: a letter or a digit, in any alphabet. */
export function hasTitleText(title: string | null | undefined): boolean {
  return !!title && /[\p{L}\p{N}]/u.test(title);
}

/** The promotion's title, or «Акция» when the owner typed none. */
export function promotionTitle(title: string | null | undefined): string {
  return hasTitleText(title) ? title!.trim() : "Акция";
}

/** «Акция «Весна»», or just «Акция» for a title with nothing to read (order and cart lines). */
export function promotionLabel(title: string | null | undefined): string {
  return hasTitleText(title) ? `Акция «${title!.trim()}»` : "Акция";
}
