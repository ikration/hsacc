// Build used locally and on Vercel: applies pending database migrations, then builds.
// `prisma migrate deploy` only adds new migrations; it never drops or resets data.
import { execSync } from "node:child_process";

const env = process.env;
const pooled = env.DATABASE_URL || env.POSTGRES_PRISMA_URL || env.POSTGRES_URL;
// Migrations need a direct (non-pooled) connection when one is available.
const direct = env.DATABASE_URL_UNPOOLED || env.POSTGRES_URL_NON_POOLING || pooled;
const run = (cmd, extra = {}) => execSync(cmd, { stdio: "inherit", env: { ...env, ...extra } });

// On Vercel, only production deploys change the database (preview deploys share it).
const isVercelPreview = env.VERCEL && env.VERCEL_ENV !== "production";

if (!pooled) {
  console.warn("No database URL set (DATABASE_URL). Skipping migrations.");
} else if (isVercelPreview) {
  console.log("Preview deploy: skipping migrations.");
} else {
  run("npx prisma migrate deploy", { DATABASE_URL: direct });
}
run("npx prisma generate", pooled ? { DATABASE_URL: pooled } : {});
run("npx next build");
