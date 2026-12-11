import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // All date logic must be timezone-explicit; run tests in UTC so a
    // developer's laptop timezone can never make a test pass by accident.
    env: { TZ: "UTC" },
  },
});
