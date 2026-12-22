import crypto from "node:crypto";
import { cookies, headers } from "next/headers";
import { config, type User } from "./config";
import type { Role, Session } from "./types";

const COOKIE = "pv_session";

const sign = (data: string) => crypto.createHmac("sha256", config().secret).update(data).digest("base64url");

/** Compares without leaking where the strings differ. */
export function safeEqual(a: string, b: string) {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export async function startSession(user: User) {
  const { sessionHours } = config();
  const body = Buffer.from(JSON.stringify({
    role: user.role, name: user.name, exp: Date.now() + sessionHours * 3600e3,
  } satisfies Session)).toString("base64url");
  const https = (await headers()).get("x-forwarded-proto") === "https";
  (await cookies()).set(COOKIE, `${body}.${sign(body)}`, {
    httpOnly: true, sameSite: "lax", secure: https, path: "/", maxAge: sessionHours * 3600,
  });
}

export async function endSession() {
  (await cookies()).delete(COOKIE);
}

export async function getSession(): Promise<Session | null> {
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!raw) return null;
  const [body, mac] = raw.split(".");
  if (!body || !mac || !safeEqual(mac, sign(body))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as Session;
    return s.exp > Date.now() ? s : null;
  } catch { return null; }
}

export const fail = (status: number, error: string, extra: object = {}) =>
  Response.json({ error, ...extra }, { status, headers: { "Cache-Control": "no-store" } });

/** For route handlers: the session, or the error response to return. */
export async function requireSession(role?: Role, denied = "You are not allowed to do that.") {
  const session = await getSession();
  if (!session) return { error: fail(401, "Sign in again.") } as const;
  if (role && session.role !== role) return { error: fail(403, denied) } as const;
  return { session } as const;
}

// Slow down code guessing: 8 failed sign-ins per address per 15 minutes.
const g = globalThis as unknown as { __pvFailures?: Map<string, { count: number; until: number }> };
const failures = (g.__pvFailures ??= new Map());

export function tooManyFailures(ip: string) {
  const f = failures.get(ip);
  return !!f && f.until > Date.now() && f.count >= 8;
}
export function noteFailure(ip: string) {
  const f = failures.get(ip);
  if (!f || f.until < Date.now()) failures.set(ip, { count: 1, until: Date.now() + 15 * 60e3 });
  else f.count++;
}

/** Reads a JSON body, refusing anything larger than the limit. */
export async function readJson(req: Request, limit = 10_000): Promise<Record<string, unknown> | null> {
  if (!/^application\/json/.test(req.headers.get("content-type") ?? "")) return null;
  const text = await req.text();
  if (text.length > limit) return null;
  try {
    const data = JSON.parse(text || "{}");
    return data && typeof data === "object" ? data : null;
  } catch { return null; }
}
