import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@senai/core": path.resolve(__dirname, "packages/core/src/index.ts"),
      "@senai/db": path.resolve(__dirname, "packages/db/src/index.ts"),
      "@senai/token-fleet": path.resolve(__dirname, "packages/token-fleet/src/index.ts"),
      "@senai/solver": path.resolve(__dirname, "packages/solver/src/index.ts"),
      "@senai/tutor": path.resolve(__dirname, "packages/tutor/src/index.ts"),
      "@senai/billing": path.resolve(__dirname, "apps/api/src/billing.ts"),
      "@senai/worker": path.resolve(__dirname, "apps/worker/src/index.ts")
    }
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts"]
  }
});
