"use client";

import { useState, type CSSProperties, type FormEvent } from "react";

const field: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  padding: "10px 12px",
  background: "var(--surface-2)",
  color: "var(--text-strong)",
  border: "1px solid var(--border-strong)",
  borderRadius: "var(--r-md)",
  font: "inherit",
  fontSize: 15,
};

const label: CSSProperties = { display: "grid", gap: 6, fontSize: 13, color: "var(--text-2)" };

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password }),
        credentials: "same-origin",
      });
      if (response.ok) {
        window.location.assign("/");
        return;
      }
      const body = (await response.json().catch(() => null)) as { error?: string } | null;
      setError(body?.error ?? "Sign-in failed. Please try again.");
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  return (
    <main
      style={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        padding: 16,
        background: "var(--bg)",
        color: "var(--text)",
        fontFamily: "var(--font-sans)",
      }}
    >
      <form
        onSubmit={submit}
        style={{
          width: "100%",
          maxWidth: 380,
          display: "grid",
          gap: 18,
          padding: 28,
          background: "var(--surface)",
          border: "1px solid var(--border)",
          borderRadius: "var(--r-xl)",
        }}
      >
        <div style={{ display: "grid", gap: 6 }}>
          <span style={{ fontFamily: "var(--font-serif)", fontSize: 30, color: "var(--text-strong)" }}>Safiri AI</span>
          <span style={{ fontSize: 14, color: "var(--text-3)" }}>Sign in with your company account.</span>
        </div>
        <label style={label}>
          Email
          <input
            type="email"
            name="email"
            autoComplete="username"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            style={field}
          />
        </label>
        <label style={label}>
          Password
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            style={field}
          />
        </label>
        {error && (
          <p role="alert" style={{ margin: 0, fontSize: 13, color: "var(--rose-500)" }}>
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          style={{
            padding: "11px 14px",
            background: "var(--brand)",
            color: "#16110B",
            border: "none",
            borderRadius: "var(--r-md)",
            font: "inherit",
            fontWeight: 600,
            fontSize: 15,
            cursor: busy ? "wait" : "pointer",
            opacity: busy ? 0.7 : 1,
          }}
        >
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <p style={{ margin: 0, fontSize: 12, color: "var(--text-mute)" }}>
          Forgot your password? Ask your Safiri administrator to reset it.
        </p>
      </form>
    </main>
  );
}
