"use client";

import { useState } from "react";
import { api } from "./shared";

export function LoginForm() {
  const [login, setLogin] = useState("");
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setNote("");
    if (!login.trim() || !code) { setNote("Enter your name and code."); return; }
    setBusy(true);
    try {
      const { home } = await api<{ home: string }>("/api/login", { login, code });
      location.href = home;
    } catch (err) {
      setNote((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="signin">
      <form onSubmit={submit} noValidate>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/karam-alarab-logo.svg" alt="Karam Al Arab" />
        <h1>Payment vouchers</h1>
        <label className="field"><span>Name</span>
          <input value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoCapitalize="none" autoFocus />
        </label>
        <label className="field"><span>Code</span>
          <input type="password" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="current-password" />
        </label>
        <p className="formnote" role="alert">{note}</p>
        <button className="btn" disabled={busy}>Sign in</button>
      </form>
    </main>
  );
}
