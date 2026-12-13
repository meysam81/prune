import oxlint from "eslint-plugin-oxlint";
import pluginVue from "eslint-plugin-vue";
import tseslint from "typescript-eslint";

const KY_MESSAGE = "Import request from src/lib/api.ts instead of ky.";
const NET_MESSAGE = "Use request from src/lib/api.ts for network access.";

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
    files: ["src/**/*.{ts,vue}", "mcp/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [{ name: "ky", message: KY_MESSAGE }],
          patterns: [{ group: ["ky/*"], message: KY_MESSAGE }],
        },
      ],
      "no-restricted-globals": [
        "error",
        { name: "fetch", message: "Use request from src/lib/api.ts instead of fetch." },
        { name: "XMLHttpRequest", message: NET_MESSAGE },
        { name: "WebSocket", message: NET_MESSAGE },
        { name: "EventSource", message: NET_MESSAGE },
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
        { selector: "NewExpression[callee.name='Request']", message: NET_MESSAGE },
        { selector: "MemberExpression[property.name='sendBeacon']", message: NET_MESSAGE },
        { selector: "MemberExpression[property.name='fetch']", message: NET_MESSAGE },
        {
          selector: "MemberExpression[computed=true][property.value='fetch']",
          message: NET_MESSAGE,
        },
      ],
    },
  },
  {
    files: ["src/lib/api.ts", "src/lib/api.test.ts"],
    rules: {
      "no-restricted-imports": "off",
      "no-restricted-syntax": "off",
      "no-restricted-globals": "off",
    },
  },
  {
    // The update check reads its own page from the site host, which is not the API: only the
    // bare `fetch` is lifted here.
    files: ["src/board/lib/update.ts"],
    rules: {
      "no-restricted-globals": [
        "error",
        { name: "XMLHttpRequest", message: NET_MESSAGE },
        { name: "WebSocket", message: NET_MESSAGE },
        { name: "EventSource", message: NET_MESSAGE },
      ],
    },
  },
  ...oxlint.configs["flat/recommended"],
];
