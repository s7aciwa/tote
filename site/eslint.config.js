import eslintPluginAstro from "eslint-plugin-astro";
import rootConfig from "../eslint.config.js";

export default [
  { ignores: [".astro/**", ".verify/**", "dist/**", "node_modules/**"] },
  ...rootConfig,
  ...eslintPluginAstro.configs.recommended,
  {
    files: ["**/*.astro/*.js", "**/*.astro/*.ts"],
    languageOptions: {
      globals: {
        window: "readonly",
        document: "readonly",
        navigator: "readonly",
      },
    },
  },
  {
    files: ["**/*.astro"],
    rules: {
      "no-console": "error",
    },
  },
];
