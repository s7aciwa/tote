// Shared ESLint flat config for all workspace packages.
import js from "@eslint/js";
import tseslint from "typescript-eslint";

// no-restricted-syntax selectors. Flat config keeps only the last matching entry of a rule
// for a file, so every entry that sets no-restricted-syntax repeats the lists it needs.

/** Forms that can claim a core brand without an assertion (T-02 review F1). */
const brandForgingSyntax = [
  {
    selector: "TSTypePredicate",
    message: "Type guards can forge core brands. Use a core parser instead.",
  },
  {
    selector: "TSDeclareFunction",
    message: "Overload signatures can forge core brands. Use a core parser instead.",
  },
];

/** Dynamic import() of test fakes or test helpers (ADR-001 decision 2). */
const testImportSyntax = [
  {
    selector:
      "ImportExpression[source.value=/^@tote\\/core\\/testing$|(^|\\/)testing(\\.[cm]?[jt]s)?$|(^|\\/)tests?\\//]",
    message: "Test fakes and test helpers are for test files only (ADR-001 decision 2).",
  },
  {
    selector: "ImportExpression[source.type!='Literal']",
    message: "Dynamic import() in src takes a string literal, so the lint can check it.",
  },
];

/** Static imports and re-exports of test fakes or test helpers (ADR-001 decision 2). */
const testImportRule = [
  "error",
  {
    patterns: [
      {
        regex: "^@tote/core/testing$|(^|/)testing(\\.[cm]?[jt]s)?$|(^|/)tests?/",
        message: "Test fakes and test helpers are for test files only (ADR-001 decision 2).",
      },
    ],
  },
];

export default tseslint.config(
  { ignores: ["**/dist/**", "**/coverage/**", "**/node_modules/**"] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      "no-console": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  // Type-aware rules for all TypeScript. They close the implicit any path (JSON.parse,
  // res.json(), catch bindings), which would otherwise give a typed value, such as a
  // ShopDomain[] allowlist, that never went through a core parser (ADR-001 decision 2).
  {
    files: ["**/*.ts"],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-call": "error",
    },
  },
  // Only core may create core-minted types (ShopDomain, BuyerIp, UntrustedText, ids,
  // ContinueUrl, Secret). Outside core every type assertion is banned, whatever the
  // spelling: renamed imports, qualified names, aliases and generic helpers included.
  // "as const" stays allowed.
  // Type guards (x is T, asserts x is T) and overload signatures can also claim a brand
  // without an assertion, and an inline disable comment can switch these rules off. Outside
  // core all three are banned (T-02 review F1).
  {
    files: ["**/*.ts"],
    ignores: ["packages/core/src/**"],
    linterOptions: { noInlineConfig: true },
    rules: {
      "@typescript-eslint/consistent-type-assertions": ["error", { assertionStyle: "never" }],
      "no-restricted-syntax": ["error", ...brandForgingSyntax],
    },
  },
  // Core's test fakes mint brands without real input. Only test code may use them: no
  // src/ file in any package, core included, may import @tote/core/testing, core's testing
  // module by relative path, or anything in a test folder (a test helper could re-export
  // the fakes). Static imports, re-exports and dynamic import() are all covered
  // (ADR-001 decision 2).
  // src outside core: the brand-forging selectors are repeated here, since this entry
  // replaces the no-restricted-syntax list of the entry above for these files.
  {
    files: ["packages/*/src/**/*.ts"],
    ignores: ["packages/core/src/**"],
    rules: {
      "@typescript-eslint/no-restricted-imports": testImportRule,
      "no-restricted-syntax": ["error", ...brandForgingSyntax, ...testImportSyntax],
    },
  },
  // core src: type guards are allowed (core mints brands), test imports are not.
  {
    files: ["packages/core/src/**/*.ts"],
    ignores: ["packages/core/src/testing.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": testImportRule,
      "no-restricted-syntax": ["error", ...testImportSyntax],
    },
  },
);
