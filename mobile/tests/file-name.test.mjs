// A file name safe for the app's cache folder (lib/file-name.ts): supplier names are typed by the owner.
import assert from "node:assert/strict";
import { test } from "node:test";
import { safeFileName } from "../src/lib/file-name.ts";

test("slashes and other characters a path can't hold become «_»", () => {
  assert.equal(safeFileName("заказ_ИП А/Б.xlsx"), "заказ_ИП А_Б.xlsx");
  assert.equal(
    safeFileName('сопоставление_a\\b:c*d?"e<f>g|h.xlsx'),
    "сопоставление_a_b_c_d__e_f_g_h.xlsx",
  );
  assert.equal(safeFileName("a\nb.xlsx"), "a_b.xlsx");
});

test("a plain name stays as it is; an empty one gets a name", () => {
  assert.equal(safeFileName("заказ_Канат.xlsx"), "заказ_Канат.xlsx");
  assert.equal(safeFileName("../x.xlsx"), "_x.xlsx");
  assert.equal(safeFileName("   "), "file");
});
