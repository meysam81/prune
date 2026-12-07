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
  ...oxlint.configs["flat/recommended"],
];
