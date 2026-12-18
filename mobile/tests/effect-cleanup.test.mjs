// The bug of #181/#182: `useEffect(() => bind(quickAdd))` returned `quickAdd`, React ran it as the
// effect's cleanup before every redraw and on unmount, and every catalog card with a «+» kept
// adding its product to the cart. The app has no render-testing library (adding one would touch
// package.json and the OTA fingerprint), so eslint.config.js forbids that shape and this test
// checks the rule still catches it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { ESLint } = require("eslint");
const eslint = new ESLint({ cwd: new URL("..", import.meta.url).pathname });

async function problems(code) {
  const [result] = await eslint.lintText(code, { filePath: "src/components/effect-check.tsx" });
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
}

test("an effect arrow that returns a call is an error", async () => {
  const code = `import { useEffect } from "react";
export function Card({ bind, add }: { bind: (f: () => void) => () => void; add: () => void }) {
  useEffect(() => bind(add));
  return null;
}
`;
  assert.equal((await problems(code)).length, 1);
});

test("braces, an explicit cleanup and a cleanup-only arrow are fine", async () => {
  const code = `import { useEffect, useLayoutEffect } from "react";
export function Card({ bind, add, sub }: { bind: (f: () => void) => void; add: () => void; sub: () => () => void }) {
  useEffect(() => {
    bind(add);
  });
  useEffect(() => {
    return sub();
  }, [sub]);
  useLayoutEffect(() => () => add(), [add]);
  return null;
}
`;
  assert.deepEqual(await problems(code), []);
});
