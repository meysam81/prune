import oxlint from "eslint-plugin-oxlint";
import pluginVue from "eslint-plugin-vue";
import tseslint from "typescript-eslint";

export default [
  ...pluginVue.configs["flat/recommended"],
  { files: ["**/*.vue"], languageOptions: { parserOptions: { parser: tseslint.parser } } },
  { files: ["**/*.ts"], languageOptions: { parser: tseslint.parser } },
  {
    files: ["**/*.vue"],
    rules: {
      "vue/html-self-closing": "off",
      "vue/max-attributes-per-line": "off",
      "vue/singleline-html-element-content-newline": "off",
      "vue/multiline-html-element-content-newline": "off",
      "vue/html-indent": "off",
      "vue/html-closing-bracket-newline": "off",
      "vue/attributes-order": "off",
      "vue/no-v-html": "error",
      "vue/multi-word-component-names": ["error", { ignores: ["Logo"] }],
    },
  },
  {
    files: ["src/**/*.{ts,vue}"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [{ name: "ky", message: "Import request from src/lib/api.ts instead of ky." }] },
      ],
      "no-restricted-globals": [
        "error",
        { name: "fetch", message: "Use request from src/lib/api.ts instead of fetch." },
      ],
      "no-restricted-properties": [
        "error",
        { object: "window", property: "fetch", message: "Use request from src/lib/api.ts." },
        { object: "globalThis", property: "fetch", message: "Use request from src/lib/api.ts." },
        { object: "self", property: "fetch", message: "Use request from src/lib/api.ts." },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "ImportExpression",
          message: "No import() under src/ (stale-tab rule); use a static import.",
        },
      ],
    },
  },
  {
    files: ["src/lib/api.ts", "src/lib/api.test.ts"],
    rules: { "no-restricted-imports": "off" },
  },
  ...oxlint.configs["flat/recommended"],
];
