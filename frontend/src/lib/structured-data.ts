// schema.org JSON-LD for search engines: the shop (home page), a product and its breadcrumbs.
// Only what a guest may see: retail prices (with a running promotion), never wholesale prices,
// cost or stock counts. Made on the server (app/page.tsx, app/products/[id]/page.tsx).
import { CONTACTS } from "@/lib/contacts";
import { SITE_URL, absoluteUrl } from "@/lib/site";
import type { ProductDetail, VariantPublic } from "@/lib/types";

/** «Chanel Coco Mademoiselle EDP»: the product's full name. */
export function productTitle(p: ProductDetail): string {
  return [p.brand.name, p.name, p.type].filter(Boolean).join(" ");
}

/**
 * The volumes a product's price is quoted by: its bottles; a product sold without bottles, its
 * testers; only then its decants (a few ml poured apart). A 5 ml decant is no price of a perfume,
 * so «от …» in results never starts from one while a bottle is on sale.
 */
export function offerVariants(p: ProductDetail): VariantPublic[] {
  const bottles = p.variants.filter((v) => !v.is_tester && !v.is_decant);
  if (bottles.length) return bottles;
  const testers = p.variants.filter((v) => v.is_tester);
  if (testers.length) return testers;
  return p.variants.filter((v) => v.is_decant);
}

/** The lowest price a guest pays for the product (see `offerVariants`), or null. */
export function fromPrice(p: ProductDetail): number | null {
  const prices = offerVariants(p).map((v) => v.price);
  return prices.length ? Math.min(...prices) : null;
}

const IN_STOCK = "https://schema.org/InStock";

/** One volume: «Chanel Coco Mademoiselle EDP 100 мл». Every listed volume can be ordered (what the
 *  shop doesn't have it brings from a supplier), so each is InStock; stock counts stay admin data. */
function offer(p: ProductDetail, v: VariantPublic, url: string) {
  const size = v.option || (v.volume_ml !== null ? `${v.volume_ml} мл` : "");
  return {
    "@type": "Offer",
    name: [productTitle(p), size, v.is_tester ? "тестер" : v.is_decant ? "распив" : ""].filter(Boolean).join(" "),
    sku: v.sku ?? undefined,
    price: v.price,
    priceCurrency: "KZT",
    availability: IN_STOCK,
    itemCondition: "https://schema.org/NewCondition",
    url,
  };
}

/** schema.org Product: search engines show the price, the photo and the availability in results. */
export function productJsonLd(p: ProductDetail, description: string) {
  const url = `${SITE_URL}/products/${p.id}`;
  const variants = offerVariants(p);
  const prices = variants.map((v) => v.price);
  // The product's own code: its main volume's (100 ml, else the first one listed) article.
  const main = variants.find((v) => v.volume_ml === 100 && v.sku) ?? variants.find((v) => v.sku);
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name: productTitle(p),
    brand: { "@type": "Brand", name: p.brand.name },
    image: p.image_url ? [absoluteUrl(p.image_url)] : undefined,
    description: p.description ?? description,
    sku: main?.sku ?? undefined,
    category: p.category_path.map((c) => c.name).join(" > ") || undefined,
    url,
    offers: variants.length
      ? {
          "@type": "AggregateOffer",
          priceCurrency: "KZT",
          lowPrice: Math.min(...prices),
          highPrice: Math.max(...prices),
          offerCount: variants.length,
          availability: IN_STOCK,
          offers: variants.map((v) => offer(p, v, url)),
        }
      : undefined,
  };
}

/** The product's trail, as the page's breadcrumbs show it: Каталог › sections › brand › product. */
export function breadcrumbJsonLd(p: ProductDetail) {
  const items = [
    { name: "Каталог", url: `${SITE_URL}/categories` },
    ...p.category_path.map((c) => ({ name: c.name, url: `${SITE_URL}/catalog?category_id=${c.id}` })),
    { name: p.brand.name, url: `${SITE_URL}/catalog?brand_id=${p.brand.id}` },
    { name: p.name, url: `${SITE_URL}/products/${p.id}` },
  ];
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: it.name,
      item: it.url,
    })),
  };
}

/** The shop itself (home page): its name, address on the web, logo and where to reach it. */
export function organizationJsonLd() {
  const phone = CONTACTS.find((c) => c.kind === "whatsapp")?.label;
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Kyko",
    url: `${SITE_URL}/`,
    logo: absoluteUrl("/logo-pearl.png"),
    description: "Оригинальная парфюмерия и косметика в розницу и оптом.",
    sameAs: CONTACTS.filter((c) => c.kind !== "whatsapp").map((c) => c.href),
    contactPoint: phone
      ? { "@type": "ContactPoint", telephone: phone.replace(/\s/g, ""), contactType: "customer service", availableLanguage: ["ru"] }
      : undefined,
  };
}
