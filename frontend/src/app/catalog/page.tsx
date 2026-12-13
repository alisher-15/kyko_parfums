import type { Metadata } from "next";
import { Suspense } from "react";
import { Spinner } from "@/components/ui";
import { catalogCanonical, catalogDescription, catalogHeading, catalogSubject, type CatalogNames } from "@/lib/catalog-heading";
import { SITE_OPEN_GRAPH, SITE_URL, publicBrand, publicCategories, publicPromotion } from "@/lib/site";
import { CatalogView } from "./catalog-view";

type SearchParams = Awaited<PageProps<"/catalog">["searchParams"]>;

function toParams(sp: SearchParams): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(key, v);
  }
  return params;
}

/** The names the address only gives ids of, read as a guest (kept a few minutes), with the
 *  list's size where the API says it. */
async function names(params: URLSearchParams): Promise<CatalogNames & { count?: number }> {
  const { kind, keys } = catalogSubject(params);
  const id = Number(keys[0]?.[1]);
  if (kind === "category_id") {
    const node = (await publicCategories())?.find((c) => c.id === id);
    return node ? { section: node.name, count: node.product_count } : {};
  }
  if (kind === "brand_id") {
    const brand = await publicBrand(id);
    return brand ? { brand: brand.name, count: brand.product_count } : {};
  }
  if (kind === "promotion_id") return { promotion: (await publicPromotion(id))?.title ?? null };
  return {};
}

/**
 * Each list has its own title, description and canonical address: a section, a brand, a
 * collection or a promotion, not «Все товары» everywhere; filters on top of a list point to the
 * list itself (lib/catalog-heading.ts). Searches are not indexed.
 */
export async function generateMetadata(props: PageProps<"/catalog">): Promise<Metadata> {
  const params = toParams(await props.searchParams);
  const subject = catalogSubject(params);
  const known = await names(params);
  const heading = catalogHeading(params, known);
  if (subject.kind === "search") {
    return { title: `Поиск: ${heading}`, robots: { index: false, follow: true } };
  }
  const title = subject.kind === "all" ? "Все товары" : heading;
  const url = `${SITE_URL}${catalogCanonical(params)}`;
  return {
    title,
    description: catalogDescription(title, known.count),
    alternates: { canonical: url },
    openGraph: { ...SITE_OPEN_GRAPH, url, title, description: catalogDescription(title, known.count) },
  };
}

export default async function CatalogPage(props: PageProps<"/catalog">) {
  // The list's name for the page's heading before the browser has the tree (a section's, a
  // brand's): in the HTML for search engines too.
  const known = await names(toParams(await props.searchParams));
  return (
    <Suspense fallback={<Spinner />}>
      <CatalogView names={{ section: known.section, brand: known.brand, promotion: known.promotion }} />
    </Suspense>
  );
}
