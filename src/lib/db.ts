import { PrismaClient } from "@prisma/client";

// Vercel's Neon integration sets DATABASE_URL; older Vercel Postgres sets POSTGRES_PRISMA_URL / POSTGRES_URL.
const url = process.env.DATABASE_URL || process.env.POSTGRES_PRISMA_URL || process.env.POSTGRES_URL;

const g = globalThis as unknown as { prisma?: PrismaClient };
export const db = g.prisma ?? new PrismaClient(url ? { datasourceUrl: url } : undefined);
if (process.env.NODE_ENV !== "production") g.prisma = db;
