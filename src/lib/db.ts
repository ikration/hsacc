import { PrismaClient } from "@prisma/client";

// Vercel's Neon integration sets DATABASE_URL; older Vercel Postgres sets POSTGRES_PRISMA_URL / POSTGRES_URL.
const url = process.env.DATABASE_URL || process.env.POSTGRES_PRISMA_URL || process.env.POSTGRES_URL;

const g = globalThis as unknown as { prisma?: PrismaClient };
// Saves that touch stock also recalculate it, so allow transactions a little longer than Prisma's 5 seconds.
export const db = g.prisma ?? new PrismaClient({ ...(url ? { datasourceUrl: url } : {}), transactionOptions: { timeout: 30000, maxWait: 10000 } });
if (process.env.NODE_ENV !== "production") g.prisma = db;
