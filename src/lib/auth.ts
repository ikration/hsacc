import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { db } from "./db";

const COOKIE = "hs_session";
const DAYS = 30;
const hash = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

export type CurrentUser = { id: number; name: string; username: string; role: "OWNER" | "STAFF" };

export async function createSession(userId: number) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + DAYS * 86400_000);
  await db.session.create({ data: { id: hash(token), userId, expiresAt } });
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) await db.session.deleteMany({ where: { id: hash(token) } });
  jar.delete(COOKIE);
}

// cache(): the layout and the page both ask for the user; one database read per request is enough.
export const getUser = cache(async (): Promise<CurrentUser | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const s = await db.session.findUnique({ where: { id: hash(token) }, select: { expiresAt: true, user: { select: { id: true, name: true, username: true, role: true, active: true } } } });
  if (!s || s.expiresAt < new Date() || !s.user.active) return null;
  const { id, name, username, role } = s.user;
  return { id, name, username, role };
});

export async function requireUser(): Promise<CurrentUser> {
  const u = await getUser();
  if (!u) redirect("/login");
  return u;
}

export async function requireOwner(): Promise<CurrentUser> {
  const u = await requireUser();
  if (u.role !== "OWNER") throw new Error("Only the owner can do this.");
  return u;
}

export async function verifyLogin(username: string, password: string) {
  const user = await db.user.findUnique({ where: { username: username.trim().toLowerCase() } });
  if (!user || !user.active) return null;
  return (await bcrypt.compare(password, user.passwordHash)) ? user : null;
}

export const hashPassword = (p: string) => bcrypt.hash(p, 12);
