import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const packages = ["agents", "cli", "core", "memory", "providers", "server", "tools", "workspace"];

export default defineConfig({
  resolve: {
    // Tests run against the source, so there is no build step between an edit and a test.
    alias: Object.fromEntries(
      packages.map((name) => [
        `@waoss/${name}`,
        fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url)),
      ]),
    ),
  },
  test: {
    include: ["tests/**/*.test.ts"],
    testTimeout: 20_000,
  },
});
