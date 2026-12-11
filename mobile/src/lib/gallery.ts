import type { ProductDetail, VariantPublic } from "./types";

export interface Slide {
  key: string;
  src: string | null | undefined;
  alt: string;
  /** A decant picture: shown larger (see DECANT_ZOOM). */
  zoom?: boolean;
}

/**
 * A decant picture is a square of 1800 px with about a tenth of empty margin on every side (its
 * own light backdrop), so on the product screen the vials looked small. Such a slide keeps less
 * margin and is shown this much larger, cropping only the empty margin. The website does the same.
 */
export const DECANT_ZOOM = 1.2;

/** A picture of decant volumes: the generic one (/decants/5.webp) or a product's own composite. */
export function isDecantPicture(src: string | null | undefined): boolean {
  return !!src && src.includes("/decants/");
}

/**
 * The photos of a product with decants (распивы): one picture per size (the variant's own
 * photo, 3 / 5 / 10 ml), then the bottle itself. The selected variant decides which slide is
 * shown: a decant's own, or the last one for the bottle and the tester. Swiping only moves the
 * gallery, it never changes the selection. Null when there is no decant picture to show (the
 * shop hides decants, or they have no photos): the page shows its single photo as before.
 * The website has the same (frontend/src/lib/gallery.ts).
 */
export function gallerySlides(
  product: Pick<ProductDetail, "variants" | "image_url">,
  variant: VariantPublic | undefined,
): { slides: Slide[]; index: number } | null {
  const sizes = product.variants
    .filter((v) => v.is_decant && v.photo_url)
    .sort((a, b) => (a.volume_ml ?? 0) - (b.volume_ml ?? 0));
  if (sizes.length === 0) return null;
  const bottle = product.variants.find((v) => !v.is_decant && !v.is_tester && v.photo_url);
  const slides: Slide[] = [
    ...sizes.map((v) => ({
      key: `decant-${v.id}`,
      src: v.photo_url,
      alt: `Распив ${v.volume_ml} мл`,
      zoom: isDecantPicture(v.photo_url),
    })),
    {
      key: "bottle",
      src:
        (variant && !variant.is_decant ? variant.photo_url : null) ??
        product.image_url ??
        bottle?.photo_url,
      alt: "Флакон",
    },
  ];
  const own = variant?.is_decant ? sizes.findIndex((v) => v.id === variant.id) : -1;
  return { slides, index: own >= 0 ? own : slides.length - 1 };
}
