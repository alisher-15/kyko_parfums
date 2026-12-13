import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { APP_STORE_ID } from "@/lib/apps";
import { money, variantsLine } from "@/lib/format";
import { SITE_IMAGE, SITE_OPEN_GRAPH, SITE_URL, absoluteUrl, jsonLdHtml, publicProduct } from "@/lib/site";
import { breadcrumbJsonLd, fromPrice, productJsonLd, productTitle } from "@/lib/structured-data";
import type { ProductDetail, ProductShown } from "@/lib/types";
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

/** What of the guest's product goes into the page for the browser: everything but the prices,
 *  the deals and the stock, which belong to the viewer's own answer. Listed field by field, so a
 *  new field of the API reaches the page only when added here. */
function shownProduct(p: ProductDetail): ProductShown {
  return {
    id: p.id,
    name: p.name,
    brand: { id: p.brand.id, name: p.brand.name },
    category_id: p.category_id,
    category_path: p.category_path,
    kind: p.kind,
    type: p.type,
    category: p.category,
    gender: p.gender,
    longevity: p.longevity,
    image_url: p.image_url,
    volumes: p.volumes,
    options: p.options,
    is_new: p.is_new,
    top_notes: p.top_notes,
    mid_notes: p.mid_notes,
    base_notes: p.base_notes,
    description: p.description,
    variants: p.variants.map((v) => ({
      id: v.id,
      volume_ml: v.volume_ml,
      option: v.option,
      is_tester: v.is_tester,
      is_decant: v.is_decant,
      sku: v.sku,
      photo_url: v.photo_url,
    })),
  };
}

/** Title, description and the link preview (photo, price) are made on the server, for search
 *  engines and messengers. */
export async function generateMetadata(props: PageProps<"/products/[id]">): Promise<Metadata> {
  const { id } = await props.params;
  const { product: p, missing } = await publicProduct(Number(id));
  if (missing) notFound();
  if (!p) return { title: "Товар" };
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
 * role, so ProductView asks for them in the browser and gets none from here (`shownProduct`);
 * only the JSON-LD, written here, uses the guest's prices. A hidden, deleted or unknown product
 * is a real 404 (not-found.tsx); an API that doesn't answer leaves the page to the browser.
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
      <ProductView id={Number(id)} initial={p && shownProduct(p)} />
    </>
  );
}
