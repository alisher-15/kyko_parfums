import type {
  AdminProduct,
  AdminVariant,
  VariantSearchItem,
  VariantSupplierPrice,
} from "./admin-types";

/**
 * What the summary of a scanned volume shows (components/admin/product-summary.tsx), whoever
 * scanned it. The owner's comes from the full product card (`fromAdminProduct`): the cost, the
 * markups, the suppliers' prices, every barcode. A cashier's or the warehouse's comes from the
 * till's lookups (`fromSearchItems`), which never carry the cost: the API blanks it for them.
 */
export interface SummaryVolume {
  id: number;
  volume_ml: number | null;
  option?: string;
  is_tester: boolean;
  is_decant?: boolean;
  is_active: boolean;
  stock: number;
  retail_price: number;
  wholesale_price: number | null;
  bulk_price: number | null;
  cost_price: number | null;
  sku: string | null;
  /** null: not known here (the till's search doesn't send them), the line is left out. */
  barcodes: string[] | null;
  photo_url: string | null;
}

export interface SummaryData {
  productId: number;
  brand: string;
  name: string;
  type: string | null;
  imageUrl: string | null;
  productActive: boolean;
  /** null: the product no longer has the volume asked for. */
  volume: SummaryVolume | null;
  others: SummaryVolume[];
  supplierPrices: VariantSupplierPrice[];
  /** The owner's view: the cost, the markups and the suppliers. */
  owner: boolean;
}

/**
 * An empty decant (hidden, unpriced): the summary leaves it out, as the products list does. The
 * rule of `format.isEmptyDecant`, repeated here: Node's unit tests load this file, and Node can't
 * resolve format's runtime import without the `.ts` ending that the app's tsconfig refuses.
 */
function emptyDecant(v: AdminVariant): boolean {
  return !!v.is_decant && !v.is_active && !(v.retail_price > 0);
}

function fromVariant(v: AdminVariant): SummaryVolume {
  return {
    id: v.id,
    volume_ml: v.volume_ml,
    option: v.option,
    is_tester: v.is_tester,
    is_decant: v.is_decant,
    is_active: v.is_active,
    stock: v.stock,
    retail_price: v.retail_price,
    wholesale_price: v.wholesale_price,
    bulk_price: v.bulk_price,
    cost_price: v.cost_price,
    sku: v.sku,
    barcodes: v.barcodes,
    photo_url: v.photo_url,
  };
}

/** The owner's summary: one volume of the product card, its other volumes (empty decants left out). */
export function fromAdminProduct(
  p: AdminProduct,
  variantId: number,
  prices: VariantSupplierPrice[],
): SummaryData {
  const v = p.variants.find((x) => x.id === variantId);
  return {
    productId: p.id,
    brand: p.brand.name,
    name: p.name,
    type: p.type,
    imageUrl: p.image_url,
    productActive: p.is_active,
    volume: v ? fromVariant(v) : null,
    others: v ? p.variants.filter((x) => x.id !== v.id && !emptyDecant(x)).map(fromVariant) : [],
    supplierPrices: prices.filter((x) => x.variant_id === variantId),
    owner: true,
  };
}

function fromItem(i: VariantSearchItem, barcodes: string[] | null): SummaryVolume {
  return {
    id: i.variant_id,
    volume_ml: i.volume_ml,
    option: i.option,
    is_tester: i.is_tester,
    is_decant: i.is_decant,
    is_active: i.is_active,
    stock: i.stock,
    retail_price: i.retail_price,
    wholesale_price: i.wholesale_price,
    bulk_price: i.bulk_price,
    // Never shown to them; the API sends none anyway.
    cost_price: null,
    sku: i.sku,
    barcodes,
    photo_url: null,
  };
}

/**
 * A cashier's or the warehouse's summary of the volume `shownId`: the scanned one (`scanned`, read
 * by `code`) or another volume of its product that the till's search found (`siblings`, any
 * product's: only this one's are kept; the lookup's copy of the scanned one wins). No cost, no
 * markups, no suppliers; the barcode is known only for the scanned volume (the code read, unless
 * it was the SKU).
 */
export function fromSearchItems(
  scanned: VariantSearchItem,
  code: string,
  siblings: VariantSearchItem[],
  shownId: number = scanned.variant_id,
): SummaryData {
  const mine = new Map<number, VariantSearchItem>();
  for (const s of siblings) {
    if (s.product_id === scanned.product_id && !mine.has(s.variant_id)) mine.set(s.variant_id, s);
  }
  // The lookup's own copy of the scanned volume (read again on refresh) wins over the search's.
  mine.set(scanned.variant_id, scanned);
  const item = mine.get(shownId) ?? mine.get(scanned.variant_id)!;
  // The lookup reads an SKU too: a code that is the volume's SKU is no barcode of it.
  const read = code && code.toLowerCase() !== (scanned.sku ?? "").toLowerCase() ? code : "";
  const barcodes = (i: VariantSearchItem) =>
    i.variant_id === scanned.variant_id && read ? [read] : null;
  return {
    productId: item.product_id,
    brand: item.brand_name,
    name: item.product_name,
    type: null,
    imageUrl: item.image_url,
    productActive: item.product_active,
    volume: fromItem(item, barcodes(item)),
    others: [...mine.values()]
      .filter((o) => o.variant_id !== item.variant_id)
      .map((o) => fromItem(o, barcodes(o))),
    supplierPrices: [],
    owner: false,
  };
}

/** The till's search for a scanned volume's product: its name finds the product's volumes. */
export function volumesQuery(item: VariantSearchItem): { q: string; limit: number } {
  return { q: `${item.brand_name} ${item.product_name}`.trim().slice(0, 200), limit: 50 };
}

/** Whether a customer sees the volume on the site (as the products list counts it). */
export function onSale(data: SummaryData, v: SummaryVolume): boolean {
  return v.is_active && data.productActive && v.retail_price > 0;
}
