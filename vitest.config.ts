import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@openstudy/core": path.resolve(__dirname, "packages/core/src/index.ts"),
      "@openstudy/db": path.resolve(__dirname, "packages/db/src/index.ts"),
      "@openstudy/token-fleet": path.resolve(__dirname, "packages/token-fleet/src/index.ts"),
      "@openstudy/solver": path.resolve(__dirname, "packages/solver/src/index.ts"),
      "@openstudy/tutor": path.resolve(__dirname, "packages/tutor/src/index.ts"),
      "@openstudy/billing": path.resolve(__dirname, "apps/api/src/billing.ts"),
      "@openstudy/worker": path.resolve(__dirname, "apps/worker/src/index.ts")
    }
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts"]
  }
});
