// The summary of a scanned volume (lib/summary-model.ts): what the owner and the other staff see.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fromAdminProduct,
  fromSearchItems,
  onSale,
  volumesQuery,
} from "../src/lib/summary-model.ts";

const variant = (id, extra = {}) => ({
  id,
  product_id: 7,
  volume_ml: 50,
  option: "",
  is_tester: false,
  is_decant: false,
  sku: `S${id}`,
  stock: 3,
  retail_price: 50000,
  wholesale_price: 40000,
  bulk_price: null,
  cost_price: 25000,
  retail_markup: 100,
  wholesale_markup: 60,
  bulk_markup: null,
  barcodes: [`460000000000${id}`],
  photo_url: null,
  is_active: true,
  ...extra,
});

const product = {
  id: 7,
  brand: { id: 1, name: "CHANEL" },
  name: "Coco Mademoiselle",
  type: "EDP",
  image_url: "/bottles/coco.webp",
  is_active: true,
  variants: [
    variant(1),
    variant(2, { volume_ml: 100 }),
    // An empty decant: hidden, unpriced, never listed.
    variant(3, { volume_ml: 3, is_decant: true, is_active: false, retail_price: 0 }),
    variant(4, { volume_ml: 5, is_decant: true, retail_price: 4000 }),
  ],
};

const item = (id, extra = {}) => ({
  variant_id: id,
  product_id: 7,
  brand_name: "CHANEL",
  product_name: "Coco Mademoiselle",
  volume_ml: 50,
  option: "",
  is_tester: false,
  is_decant: false,
  sku: `S${id}`,
  image_url: "/bottles/coco.webp",
  stock: 3,
  retail_price: 50000,
  wholesale_price: 40000,
  bulk_price: null,
  cost_price: null,
  is_active: true,
  product_active: true,
  ...extra,
});

test("the owner sees the cost, the suppliers and the other volumes without empty decants", () => {
  const prices = [
    { variant_id: 1, supplier_id: 1, supplier: "Канат", is_main: true, price: 25000, latest: true },
    { variant_id: 2, supplier_id: 1, supplier: "Канат", is_main: true, price: 45000, latest: true },
  ];
  const d = fromAdminProduct(product, 1, prices);
  assert.equal(d.owner, true);
  assert.equal(d.volume.cost_price, 25000);
  assert.deepEqual(d.volume.barcodes, ["4600000000001"]);
  assert.deepEqual(
    d.others.map((o) => o.id),
    [2, 4],
  );
  assert.deepEqual(
    d.supplierPrices.map((p) => p.price),
    [25000],
  );
  assert.equal(d.type, "EDP");
});

test("a volume the product no longer has shows none", () => {
  const d = fromAdminProduct(product, 99, []);
  assert.equal(d.volume, null);
  assert.deepEqual(d.others, []);
});

test("a cashier's summary has no cost and keeps only this product's volumes", () => {
  const siblings = [item(1, { stock: 2 }), item(2, { volume_ml: 100 }), item(9, { product_id: 8 })];
  const d = fromSearchItems(item(1, { cost_price: 25000, stock: 3 }), "4600000000001", siblings);
  assert.equal(d.owner, false);
  assert.equal(d.volume.id, 1);
  assert.equal(d.volume.cost_price, null);
  // The barcode lookup's copy of the scanned volume wins over the search's.
  assert.equal(d.volume.stock, 3);
  assert.deepEqual(d.volume.barcodes, ["4600000000001"]);
  assert.deepEqual(
    d.others.map((o) => o.id),
    [2],
  );
  assert.equal(d.others[0].barcodes, null);
  assert.deepEqual(d.supplierPrices, []);
});

test("a cashier taps another volume; a hidden scanned volume stays listed", () => {
  const scanned = item(1, { is_active: false });
  const d = fromSearchItems(scanned, "4600000000001", [item(2, { volume_ml: 100 })], 2);
  assert.equal(d.volume.id, 2);
  assert.equal(d.volume.barcodes, null);
  assert.deepEqual(
    d.others.map((o) => [o.id, o.barcodes]),
    [[1, ["4600000000001"]]],
  );
  // A volume that went away falls back to the scanned one.
  assert.equal(fromSearchItems(scanned, "x", [], 5).volume.id, 1);
});

test("a scanned SKU is shown as the SKU, not as a barcode", () => {
  const d = fromSearchItems(item(1, { sku: "KY-50" }), "ky-50", []);
  assert.equal(d.volume.sku, "KY-50");
  assert.equal(d.volume.barcodes, null);
});

test("on the site: shown volume and product, with a price", () => {
  const d = fromSearchItems(item(1), "", []);
  assert.equal(onSale(d, d.volume), true);
  assert.equal(onSale({ ...d, productActive: false }, d.volume), false);
  assert.equal(onSale(d, { ...d.volume, retail_price: 0 }), false);
  assert.equal(onSale(d, { ...d.volume, is_active: false }), false);
});

test("the till's search for the product's volumes", () => {
  assert.deepEqual(volumesQuery(item(1)), { q: "CHANEL Coco Mademoiselle", limit: 50 });
  assert.equal(volumesQuery(item(1, { product_name: "x".repeat(300) })).q.length, 200);
});
