import path from "node:path";
import type { Role } from "./types";

export type User = { role: Role; name: string; login: string; code: string };

/** Settings from the environment. Checked on first use so a missing value fails loudly. */
export function config() {
  const env = process.env;
  const users: User[] = [
    { role: "ameer", name: "Ameer", login: env.AMEER_LOGIN ?? "", code: env.AMEER_CODE ?? "" },
    { role: "amjad", name: "Amjad", login: env.AMJAD_LOGIN ?? "", code: env.AMJAD_CODE ?? "" },
  ];
  // Optional third sign-in: the history dashboard.
  if (env.DEVELOPER_LOGIN && env.DEVELOPER_CODE) {
    users.push({ role: "developer", name: "Developer", login: env.DEVELOPER_LOGIN, code: env.DEVELOPER_CODE });
  }
  const secret = env.SESSION_SECRET ?? "";
  const missing: string[] = [];
  if (secret.length < 32) missing.push("SESSION_SECRET (32+ characters)");
  for (const u of users) {
    if (!u.login) missing.push(`${u.role.toUpperCase()}_LOGIN`);
    if (!u.code) missing.push(`${u.role.toUpperCase()}_CODE`);
  }
  if (missing.length) throw new Error("Missing settings: " + missing.join(", "));
  return {
    users,
    secret,
    sessionHours: 12,
    autoPost: env.ODOO_AUTO_POST === "1",
    storageDir: path.resolve(/*turbopackIgnore: true*/ env.STORAGE_DIR || "./storage"),
  };
}
