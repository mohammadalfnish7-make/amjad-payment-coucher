import { audit, requestInfo } from "@/lib/audit";
import { config } from "@/lib/config";
import { fail, noteFailure, readJson, safeEqual, startSession, tooManyFailures } from "@/lib/session";

export async function POST(req: Request) {
  const info = requestInfo(req);
  if (tooManyFailures(info.ip)) {
    audit({ kind: "signin.blocked", actor: "unknown", summary: "Sign-in blocked after too many wrong attempts", detail: info });
    return fail(429, "Too many wrong attempts. Try again in 15 minutes.");
  }
  const body = await readJson(req);
  if (!body) return fail(400, "The request could not be read.");
  const login = String(body.login ?? "").trim().toLowerCase();
  const user = config().users.find((u) =>
    safeEqual(login, u.login.toLowerCase()) && safeEqual(String(body.code ?? ""), u.code));
  if (!user) {
    noteFailure(info.ip);
    // The code that was typed is never recorded.
    audit({ kind: "signin.failed", actor: login.slice(0, 40) || "unknown", summary: "Wrong name or code", detail: info });
    return fail(401, "That name and code do not match.");
  }
  await startSession(user);
  audit({ kind: "signin", actor: user.name, summary: `${user.name} signed in`, detail: info });
  return Response.json({ home: `/${user.role}` });
}
