// A new product's form and «Фото и описание из базы ароматов» (lib/suggestion-fill.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  brandFor,
  fillFields,
  looksLikePastedLink,
  nextChoice,
  takesFields,
  offeredFields,
  replaceKept,
  searchKey,
} from "../src/lib/suggestion-fill.ts";

const EMPTY = {
  name: "",
  type: "",
  gender: "",
  category: "",
  top_notes: "",
  mid_notes: "",
  base_notes: "",
  description: "",
};

const coco = {
  card: { name: "Coco Mademoiselle", type: "EDP", gender: "female" },
  sure: true,
  usePhoto: true,
  useFacts: true,
  description: "Coco Mademoiselle от Chanel — женский аромат.",
  topNotes: "апельсин, бергамот",
  midNotes: "роза, жасмин",
  baseNotes: "пачули",
  group: "Цветочные",
};

test("a choice fills the empty fields", () => {
  const r = fillFields({ ...EMPTY, name: "coco mademoiselle" }, {}, offeredFields(coco));
  assert.equal(r.form.top_notes, "апельсин, бергамот");
  assert.equal(r.form.category, "Цветочные");
  assert.equal(r.form.type, "EDP");
  assert.equal(r.form.gender, "female");
  // The name typed for the search stays, and differs only in letter case: nothing to replace.
  assert.equal(r.form.name, "coco mademoiselle");
  assert.deepEqual(r.kept, []);
  assert.equal(r.filled.name, undefined);
});

test("a field the owner typed stays and is offered for «Заменить»", () => {
  const mine = { ...EMPTY, name: "Coco", description: "Свой текст" };
  const r = fillFields(mine, {}, offeredFields(coco));
  assert.equal(r.form.description, "Свой текст");
  assert.deepEqual(r.kept, ["name", "description"]);
  const replaced = replaceKept(r.form, r.filled, offeredFields(coco), r.kept);
  assert.equal(replaced.form.description, coco.description);
  assert.equal(replaced.form.name, "Coco Mademoiselle");
  assert.deepEqual(replaced.kept, []);
});

test("another choice replaces only what the suggestion wrote and nobody changed", () => {
  const first = fillFields(EMPTY, {}, offeredFields(coco));
  // The owner corrects the heart notes by hand.
  const edited = { ...first.form, mid_notes: "роза" };
  const other = {
    ...coco,
    card: { name: "Coco Noir", type: "EDP", gender: "female" },
    topNotes: "грейпфрут",
    midNotes: "жасмин",
    baseNotes: "",
    group: "",
  };
  const r = fillFields(edited, first.filled, offeredFields(other));
  assert.equal(r.form.top_notes, "грейпфрут");
  assert.equal(r.form.mid_notes, "роза");
  assert.deepEqual(r.kept, ["mid_notes"]);
  // What the new choice has nothing for is emptied where the old one wrote it.
  assert.equal(r.form.base_notes, "");
  assert.equal(r.form.category, "");
  assert.equal(r.form.name, "Coco Noir");
});

test("unticking «Взять ноты и описание» takes the suggestion's facts back", () => {
  const first = fillFields(EMPTY, {}, offeredFields(coco));
  const r = fillFields(first.form, first.filled, offeredFields({ ...coco, useFacts: false }));
  assert.equal(r.form.description, "");
  assert.equal(r.form.top_notes, "");
  assert.equal(r.form.name, "Coco Mademoiselle");
  assert.equal(r.form.type, "EDP");
});

test("no choice at all clears what the suggestion wrote", () => {
  const first = fillFields(EMPTY, {}, offeredFields(coco));
  const r = fillFields(first.form, first.filled, offeredFields({ ...coco, card: null }));
  assert.deepEqual(r.form, EMPTY);
});

test("a product that is not a perfume gets no perfume fields", () => {
  const offer = offeredFields(coco, false);
  assert.equal(offer.top_notes, "");
  assert.equal(offer.type, "");
  assert.equal(offer.description, coco.description);
});

test("the shop's brand for a fragrance's brand", () => {
  const brands = [
    { id: 1, name: "CHANEL" },
    { id: 2, name: "By Kilian" },
    { id: 3, name: "Hermès" },
    { id: 4, name: "Dolce & Gabbana" },
  ];
  assert.equal(brandFor(brands, "Chanel")?.id, 1);
  assert.equal(brandFor(brands, "Kilian")?.id, 2);
  assert.equal(brandFor(brands, "Hermes")?.id, 3);
  assert.equal(brandFor(brands, "Dolce&Gabbana")?.id, 4);
  assert.equal(brandFor(brands, "Dior"), null);
  assert.equal(brandFor([...brands, { id: 5, name: "chanel" }], "Chanel"), null);
});

test("a search waits for the brand and the name", () => {
  assert.equal(searchKey("", "Coco", "", ""), null);
  assert.equal(searchKey("Chanel", "C", "", ""), null);
  assert.equal(searchKey(" Chanel ", "Coco ", "EDP", "3145 891"), "Chanel|Coco|EDP|3145891");
});

test("a pasted link is told from typing", () => {
  const url = "https://www.fragrantica.ru/perfume/Chanel/Coco-Mademoiselle-611.html";
  assert.ok(looksLikePastedLink("", url));
  assert.ok(looksLikePastedLink("", `Вот: ${url}`));
  assert.ok(!looksLikePastedLink(url.slice(0, -1), url));
  assert.ok(!looksLikePastedLink("", "Coco Mademoiselle Chanel eau de parfum"));
});

test("a doubtful guess (nothing ticked) writes nothing, not even its type and gender", () => {
  const low = { ...coco, sure: false, usePhoto: false, useFacts: false };
  assert.deepEqual(offeredFields(low), EMPTY);
  assert.equal(takesFields(low), false);
  // A sure fragrance whose photo and notes the owner unticked keeps its name, type and gender.
  const unticked = offeredFields({ ...coco, usePhoto: false, useFacts: false });
  assert.equal(unticked.name, "Coco Mademoiselle");
  assert.equal(unticked.top_notes, "");
  // A Fragrantica link with only its photo still gives its name.
  assert.equal(offeredFields({ ...coco, useFacts: false }).name, "Coco Mademoiselle");
});

test("a new answer keeps the owner's photo and its own ticks", () => {
  const a = { card: { url: "f/1" }, sure: true, usePhoto: true, useFacts: false };
  // A tick on the same card is taken as it is.
  const unticked = { ...a, usePhoto: false };
  assert.equal(nextChoice(a, unticked, false, false), unticked);
  // The same fragrance again (a Parfumo match picked for its notes): the photo stays unticked,
  // the notes it now has are taken.
  const again = { card: { url: "f/1" }, sure: true, usePhoto: true, useFacts: true };
  assert.deepEqual(nextChoice(unticked, again, false, false), { ...again, usePhoto: false });
  // …and a new search of a fragrance whose notes the owner unticked keeps them unticked.
  const noNotes = { ...again, useFacts: false };
  assert.equal(
    nextChoice(noNotes, { ...again, card: { url: "f/1" } }, false, true).useFacts,
    false,
  );
  // Another fragrance never replaces an uploaded photo by itself.
  const other = { card: { url: "f/2" }, sure: true, usePhoto: true, useFacts: true };
  assert.equal(nextChoice(a, other, true, false).usePhoto, false);
  assert.equal(nextChoice(a, other, false, false).usePhoto, true);
});

test("a low guess that comes back sure is taken as the new answer says", () => {
  const low = { card: { url: "f/1" }, sure: false, usePhoto: false, useFacts: false };
  const sure = { card: { url: "f/1" }, sure: true, usePhoto: true, useFacts: true };
  assert.deepEqual(nextChoice(low, sure, false, true), sure);
  // …but still never over a photo the owner uploaded.
  assert.equal(nextChoice(low, sure, true, true).usePhoto, false);
});

test("a fragrance the owner made their own stays theirs when a search brings it back low", () => {
  const mine = { card: { url: "f/1" }, sure: true, usePhoto: false, useFacts: false };
  const low = { card: { url: "f/1" }, sure: false, usePhoto: false, useFacts: false };
  assert.equal(nextChoice(mine, low, false, true).sure, true);
});
