import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { APP_STORE_ID } from "@/lib/apps";
import { money, variantsLine } from "@/lib/format";
import { SITE_IMAGE, SITE_OPEN_GRAPH, SITE_URL, absoluteUrl, jsonLdHtml, publicProduct } from "@/lib/site";
import { breadcrumbJsonLd, fromPrice, productJsonLd, productTitle } from "@/lib/structured-data";
import type { ProductDetail } from "@/lib/types";
import { ProductView } from "./product-view";

function description(p: ProductDetail): string {
  const parts = [productTitle(p)];
  if (variantsLine(p)) parts.push(variantsLine(p));
  // The bottle's price (not a 5 ml decant's), as in the JSON-LD below.
  const from = fromPrice(p);
  if (from !== null) parts.push(`цена от ${money(from)}`);
  const notes = [p.top_notes, p.mid_notes, p.base_notes].filter(Boolean).join(", ");
  if (notes) parts.push(`ноты: ${notes}`);
  return `${parts.join(" · ")}. Оригинальная парфюмерия в розницу и оптом.`.slice(0, 300);
}

/** Title, description and the link preview (photo, price) are made on the server, for search
 *  engines and messengers. */
export async function generateMetadata(props: PageProps<"/products/[id]">): Promise<Metadata> {
  const { id } = await props.params;
  const { product: p, missing } = await publicProduct(Number(id));
  if (!p) return { title: missing ? "Товар не найден" : "Товар" };
  const url = `${SITE_URL}/products/${p.id}`;
  return {
    title: productTitle(p),
    description: description(p),
    alternates: { canonical: url },
    // Safari's banner on this page: «Открыть» takes the product to the app (a build with Universal Links).
    itunes: { appId: APP_STORE_ID, appArgument: url },
    openGraph: {
      ...SITE_OPEN_GRAPH,
      url,
      title: productTitle(p),
      description: description(p),
      images: p.image_url ? [{ url: absoluteUrl(p.image_url), width: 600, height: 600 }] : [SITE_IMAGE],
    },
  };
}

/**
 * The product as a guest sees it is rendered on the server: name, brand, photo, notes,
 * description and the volumes (without prices) are in the HTML. Prices depend on the viewer's
 * role, so ProductView asks for them in the browser. A hidden, deleted or unknown product is a
 * real 404 (not-found.tsx); an API that doesn't answer leaves the page to the browser.
 */
export default async function ProductPage(props: PageProps<"/products/[id]">) {
  const { id } = await props.params;
  const { product: p, missing } = await publicProduct(Number(id));
  if (missing) notFound();
  return (
    <>
      {p && (
        <>
          <script type="application/ld+json" dangerouslySetInnerHTML={jsonLdHtml(productJsonLd(p, description(p)))} />
          <script type="application/ld+json" dangerouslySetInnerHTML={jsonLdHtml(breadcrumbJsonLd(p))} />
        </>
      )}
      <ProductView id={Number(id)} initial={p} />
    </>
  );
}
