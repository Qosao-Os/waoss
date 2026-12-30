import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  globalIgnores(["**/dist/"]),
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    // The dashboard's script runs in the browser, not in Node.
    files: ["packages/server/public/**/*.js"],
    languageOptions: {
      globals: Object.fromEntries(
        [
          "document",
          "fetch",
          "history",
          "innerHeight",
          "location",
          "scrollTo",
          "scrollY",
          "sessionStorage",
          "TextDecoder",
          "URLSearchParams",
        ].map((name) => [name, "readonly"]),
      ),
    },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
    },
  },
);
