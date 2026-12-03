"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Icon, Logo, RunDot } from "@/components/safiri/atoms";

/**
 * One-time password setup: /set-password#token=…  (link issued by an
 * administrator). The token is read from the fragment once, removed from the
 * address bar at once, kept only in memory and posted to
 * POST /api/auth/set-password. Rules mirror lib/auth/password.ts.
 */

const MIN_LENGTH = 12;
const MAX_LENGTH = 1024;

type Phase = "reading" | "missing" | "ready" | "done" | "link-invalid" | "unavailable";
type Failure = { kind: "password" | "network" | "other"; message: string };

export default function SetPasswordPage() {
  const token = useRef<string | null | undefined>(undefined);
  const [phase, setPhase] = useState<Phase>("reading");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [touchedConfirm, setTouchedConfirm] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [linkMessage, setLinkMessage] = useState("");

  useEffect(() => {
    try {
      const theme = localStorage.getItem("safiri-theme");
      if (theme) document.documentElement.setAttribute("data-theme", theme);
    } catch {}
  }, []);

  // Read the token once, then take it out of the address bar and history.
  useEffect(() => {
    if (token.current === undefined) {
      const fragment = window.location.hash.replace(/^#/, "");
      const value = new URLSearchParams(fragment).get("token");
      token.current = value && value.trim() ? value.trim() : null;
      if (window.location.hash) {
        window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      }
    }
    setPhase(token.current ? "ready" : "missing");
  }, []);

  const tooShort = password.length < MIN_LENGTH;
  const tooLong = password.length > MAX_LENGTH;
  const mismatch = confirm !== password;
  const showMismatch = mismatch && (attempted || (touchedConfirm && confirm.length > 0));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setAttempted(true);
    setFailure(null);
    if (tooShort || tooLong || mismatch || !token.current) return;
    setBusy(true);
    try {
      const response = await fetch("/api/auth/set-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: token.current, password }),
        credentials: "same-origin",
        referrerPolicy: "no-referrer",
      });
      const body = (await response.json().catch(() => null)) as { error?: string; field?: string } | null;
      if (response.ok) {
        token.current = null;
        setPassword("");
        setConfirm("");
        setPhase("done");
        window.setTimeout(() => window.location.replace("/login"), 1200);
        return;
      }
      if (response.status === 400 && body?.field === "password") {
        setFailure({ kind: "password", message: body.error ?? `Password must be at least ${MIN_LENGTH} characters.` });
      } else if (response.status === 400) {
        token.current = null;
        setLinkMessage(body?.error ?? "This setup link is invalid, already used or expired. Ask an administrator for a new one.");
        setPhase("link-invalid");
      } else if (response.status === 403) {
        setPhase("unavailable");
      } else {
        setFailure({ kind: "other", message: body?.error ?? `Could not set your password (${response.status}). Please try again.` });
      }
    } catch {
      setFailure({ kind: "network", message: "Could not reach the server. Check your connection and try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <div className="login-panel card card-shadow">
        <div className="login-brand"><Logo size={26}/></div>

        {phase === "reading" && (
          <div role="status" className="page-loading login-status"><RunDot/> Opening your setup link…</div>
        )}

        {phase === "missing" && (
          <div className="login-body">
            <h1 className="serif login-title">Link incomplete</h1>
            <p className="login-sub">This page needs the full setup link your administrator gave you. Open the whole link again, or ask them for a new one.</p>
            <a className="btn btn--secondary login-submit" href="/login">Go to sign in</a>
          </div>
        )}

        {phase === "link-invalid" && (
          <div className="login-body" data-testid="setup-link-invalid">
            <h1 className="serif login-title">Link can't be used</h1>
            <div role="alert" className="login-alert">
              <Icon name="alert" size={14}/>
              <div>
                <strong>{linkMessage}</strong>
                <span>Setup links work once and expire after 72 hours.</span>
              </div>
            </div>
            <a className="btn btn--secondary login-submit" href="/login">Go to sign in</a>
          </div>
        )}

        {phase === "unavailable" && (
          <div className="login-body">
            <h1 className="serif login-title">No password needed</h1>
            <p className="login-sub">This workspace runs in demonstration mode without sign-in, so there is no password to set.</p>
            <a className="btn btn--primary login-submit" href="/">Open workspace</a>
          </div>
        )}

        {phase === "done" && (
          <div className="login-body">
            <h1 className="serif login-title">Password set</h1>
            <div role="status" className="admin-saved">
              <Icon name="check" size={14}/>
              <div><strong>Your password is saved.</strong> Taking you to sign in…</div>
            </div>
            <a className="btn btn--primary login-submit" href="/login">Sign in</a>
          </div>
        )}

        {phase === "ready" && (
          <form className="login-body" onSubmit={submit} aria-busy={busy} noValidate>
            <div>
              <h1 className="serif login-title">Set your password</h1>
              <p className="login-sub">Choose a password for your Safiri account. You'll sign in with your work email and this password.</p>
            </div>

            <label className="login-field">
              <span>New password</span>
              <input
                className="input"
                type={show ? "text" : "password"}
                name="new-password"
                autoComplete="new-password"
                autoFocus
                required
                minLength={MIN_LENGTH}
                maxLength={MAX_LENGTH}
                disabled={busy}
                aria-invalid={attempted && (tooShort || tooLong) ? true : undefined}
                aria-describedby="password-rule"
                value={password}
                onChange={(event) => { setPassword(event.target.value); if (failure?.kind === "password") setFailure(null); }}
              />
            </label>
            <div id="password-rule" className={"password-rule" + (password && !tooShort && !tooLong ? " is-met" : attempted ? " is-unmet" : "")}>
              <Icon name={password && !tooShort && !tooLong ? "check" : "info"} size={13}/>
              {tooLong ? "Password is too long." : `At least ${MIN_LENGTH} characters${password ? ` (${Math.min(password.length, 9999)} so far)` : ""}. A longer phrase is easier to remember and harder to guess.`}
            </div>

            <label className="login-field">
              <span>Confirm password</span>
              <input
                className="input"
                type={show ? "text" : "password"}
                name="confirm-password"
                autoComplete="new-password"
                required
                maxLength={MAX_LENGTH}
                disabled={busy}
                aria-invalid={showMismatch ? true : undefined}
                aria-describedby={showMismatch ? "confirm-error" : undefined}
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                onBlur={() => setTouchedConfirm(true)}
              />
            </label>
            {showMismatch && <div id="confirm-error" className="admin-field-error" role="alert">The passwords don't match.</div>}

            <label className="password-show">
              <input type="checkbox" checked={show} onChange={(event) => setShow(event.target.checked)}/>
              Show passwords
            </label>

            {failure && (
              <div role="alert" className="login-alert">
                <Icon name="alert" size={14}/>
                <div><strong>{failure.message}</strong></div>
              </div>
            )}

            <button type="submit" className="btn btn--primary login-submit" disabled={busy}>
              {busy ? <><RunDot color="currentColor"/> Saving…</> : "Set password"}
            </button>
            <p className="login-help">Setting a password signs you out everywhere else you are signed in.</p>
          </form>
        )}
      </div>
      <p className="login-footnote">Inventory, bookings and payments in this workspace are simulated.</p>
    </main>
  );
}
