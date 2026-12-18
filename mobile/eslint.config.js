// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require("eslint/config");
const expoConfig = require("eslint-config-expo/flat");

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ["dist/*"],
  },
  {
    rules: {
      // An effect whose arrow returns a value hands that value to React as its cleanup, which runs
      // before every redraw and on unmount. `useEffect(() => bind(add))` once made every catalog
      // card add its product to the cart by itself (#182). Write the body in braces, and
      // `return` a cleanup on purpose; `() => () => …` (a cleanup only) stays allowed.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.name=/^use(Layout|Insertion)?Effect$/] > ArrowFunctionExpression[body.type!='BlockStatement'][body.type!='ArrowFunctionExpression']",
          message:
            "Put the effect's body in braces: a value the arrow returns becomes its cleanup. Return a cleanup explicitly.",
        },
      ],
    },
  },
]);
