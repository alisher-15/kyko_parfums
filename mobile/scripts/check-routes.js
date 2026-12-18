// Checks what the phone does with the tab folders, without a phone: builds the route tree the way
// Expo Router does for iOS and asserts that every tab opens on its own first screen (its anchor),
// and that the shared screens exist in every tab. A wrong key in `unstable_settings` once made
// every tab open «Бренды» (the first screen in the list). Run: npm run check:routes
const fs = require("fs");
const path = require("path");
const router = path.resolve(__dirname, "../node_modules/expo-router/build");
const { getRoutes } = require(path.join(router, "getRoutes.js"));
const { getLayoutAnchor } = require(path.join(router, "layoutAnchor.js"));

const root = path.resolve(__dirname, "../src/app");
const SHARED = [
  "brands",
  "categories",
  "collection",
  "search",
  "wholesale",
  "orders/index",
  "orders/[id]",
  "product/[id]",
];
// tab group -> the screen it must open on
const FIRST = {
  home: "index",
  catalog: "catalog",
  favorites: "favorites",
  cart: "cart",
  admin: "admin/index",
  account: "account",
};

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

const keys = walk(root).map((p) => "./" + path.relative(root, p));
const layoutKey = keys.find((k) =>
  /\(home,catalog,favorites,cart,admin,account\)\/_layout\.tsx$/.test(k),
);
if (!layoutKey) throw new Error("the shared tab layout is missing");
const source = fs.readFileSync(path.join(root, layoutKey), "utf8");
const m = source.match(/export const unstable_settings = (\{[\s\S]*?\n\});/);
if (!m) throw new Error("the shared tab layout has no unstable_settings");
const settings = new Function(`return (${m[1]})`)();

const ctx = (k) => ({
  default: () => null,
  unstable_settings: k === layoutKey ? settings : undefined,
});
ctx.keys = () => keys;
ctx.resolve = (k) => k;
ctx.id = "check-routes";
const tree = getRoutes(ctx, {
  platform: "ios",
  ignoreEntryPoints: true,
  ignoreRequireErrors: true,
  skipGenerated: true,
});

const tabs = tree.children.find((n) => n.route === "(tabs)");
const problems = [];
for (const [group, first] of Object.entries(FIRST)) {
  const node = tabs.children.find((n) => n.route === `(${group})`);
  if (!node) {
    problems.push(`tab (${group}) is missing`);
    continue;
  }
  const names = node.children.map((c) => c.route);
  const anchor = getLayoutAnchor(node);
  if (anchor !== first)
    problems.push(
      `tab (${group}) opens on ${anchor ?? names[0] + " (no anchor)"}, expected ${first}`,
    );
  if (!names.includes(first)) problems.push(`tab (${group}) has no screen ${first}`);
  for (const s of SHARED)
    if (!names.includes(s)) problems.push(`tab (${group}) lacks the shared screen ${s}`);
}
// Tabs with a stack of their own, outside the shared screens: the staff's «Скан».
const OWN = { scan: "scan" };
for (const [group, first] of Object.entries(OWN)) {
  const node = tabs.children.find((n) => n.route === `(${group})`);
  if (!node) {
    problems.push(`tab (${group}) is missing`);
    continue;
  }
  const names = node.children.map((c) => c.route);
  if (names[0] !== first) problems.push(`tab (${group}) opens on ${names[0]}, expected ${first}`);
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`tabs ok: ${[...Object.keys(FIRST), ...Object.keys(OWN)].join(", ")}`);
