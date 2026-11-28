import { db } from "@/lib/db";
import { resetStockCheck } from "@/lib/stock";

/** Empties every table of the throwaway test database so each test file starts clean. */
export async function resetDb() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/\/hs_test(\?|$)/.test(url)) throw new Error("Refusing to wipe a database that is not hs_test");
  const tables = await db.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  await db.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  resetStockCheck();
}
