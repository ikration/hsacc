import { defineConfig } from "vitest/config";
import path from "path";
const TEST_DB = process.env.TEST_DATABASE_URL ?? "postgresql://hs:hs@localhost:5432/hs_test";
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src"), "server-only": path.resolve(__dirname, "tests/empty.ts") } },
  test: { include: ["tests/**/*.test.ts"], fileParallelism: false, testTimeout: 30000, globalSetup: ["tests/setup-db.ts"], env: { DATABASE_URL: TEST_DB } },
});
