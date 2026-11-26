import { execSync } from "child_process";
export default function setup() {
  // Tests run only against the separate, throwaway hs_test database, never the dev or live one.
  const url = process.env.TEST_DATABASE_URL ?? "postgresql://hs:hs@localhost:5432/hs_test";
  if (!/\/hs_test(\?|$)/.test(url)) throw new Error("Refusing to run tests on a non-test database");
  execSync(`psql "${url}" -q -c "DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;"`, { stdio: "ignore" });
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: url }, stdio: "ignore" });
}
