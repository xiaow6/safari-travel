"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Icon, Logo, RunDot } from "@/components/safiri/atoms";

type Check = "checking" | "ready" | "not-required";
type Failure = { kind: "invalid" | "rate-limited" | "network" | "other" | "sso" | "password-off"; message: string; retryAt?: number };

/** The words for ?signin_error= codes; the same table as lib/auth/oidc/flow.ts SIGN_IN_ERRORS (server-only module). */
const SIGN_IN_ERRORS: Record<string, string> = {
  sso_off: "Single sign-on is not set up for Safiri yet. Sign in with your password.",
  expired: "The sign-in took too long or was started in another browser. Please try again.",
  cancelled: "The sign-in was cancelled.",
  provider_unavailable: "The sign-in provider could not be reached. Please try again in a few minutes.",
  provider_misconfigured: "Single sign-on is not set up correctly. Tell your Safiri administrator.",
  provider_refused: "The sign-in provider did not accept the sign-in. Please try again.",
  invalid_token: "The sign-in could not be verified. Please try again.",
  email_not_verified: "Your provider did not confirm your e-mail address, so Safiri cannot match it to an account.",
  domain_not_allowed: "That e-mail address is not one of your organisation's addresses for Safiri.",
  no_account: "There is no active Safiri account for that e-mail address. Ask your administrator to add you.",
};
type Sso = { label: string; startUrl: string };
const ssoHref = (sso: Sso) => `${sso.startUrl}${sso.startUrl.includes("?") ? "&" : "?"}next=${encodeURIComponent("/")}`;

const formatWait = (seconds: number) =>
  seconds >= 90 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} second${seconds === 1 ? "" : "s"}`;

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [check, setCheck] = useState<Check>("checking");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [sso, setSso] = useState<Sso | null>(null);

  // A failed single sign-on comes back as ?signin_error=<code>.
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("signin_error");
    if (code) setFailure({ kind: "sso", message: SIGN_IN_ERRORS[code] ?? "The single sign-on did not complete. Please try again." });
  }, []);

  // Offer "Sign in with …" when the organisation's single sign-on is set up.
  useEffect(() => {
    if (check !== "ready") return;
    let dead = false;
    fetch("/api/auth/oidc", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { enabled?: boolean; label?: string | null; startUrl?: string | null } | null) => {
        if (!dead && body?.enabled && body.startUrl) setSso({ label: body.label || "single sign-on", startUrl: body.startUrl });
      })
      .catch(() => {});
    return () => { dead = true; };
  }, [check]);

  // Match the workspace theme the person last chose.
  useEffect(() => {
    try {
      const theme = localStorage.getItem("safiri-theme");
      if (theme) document.documentElement.setAttribute("data-theme", theme);
    } catch {}
  }, []);

  // Already signed in, or sign-in not required: there is nothing to do here.
  useEffect(() => {
    let dead = false;
    fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as { authMode?: string; user?: unknown } | null;
        if (dead) return;
        // 200 with user: null means signed out.
        if (response.ok && body?.user) window.location.replace("/");
        else setCheck(body?.authMode === "demo" ? "not-required" : "ready");
      })
      .catch(() => { if (!dead) setCheck("ready"); });
    return () => { dead = true; };
  }, []);

  const waitSeconds = failure?.retryAt ? Math.max(0, Math.ceil((failure.retryAt - now) / 1000)) : 0;
  const locked = failure?.kind === "rate-limited" && waitSeconds > 0;

  useEffect(() => {
    if (!locked) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [locked]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || locked) return;
    setBusy(true);
    setFailure(null);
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
      const body = (await response.json().catch(() => null)) as { error?: string; code?: string; sso?: Sso | null } | null;
      if (response.status === 403 && body?.code === "password_sign_in_off") {
        if (body.sso?.startUrl) setSso({ label: body.sso.label || "single sign-on", startUrl: body.sso.startUrl });
        setFailure({ kind: "password-off", message: body.error ?? "Your organisation signs in with single sign-on, not passwords." });
      } else if (response.status === 429) {
        const retryAfter = Number(response.headers.get("Retry-After"));
        const seconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 60;
        setNow(Date.now());
        setFailure({ kind: "rate-limited", message: "Too many sign-in attempts.", retryAt: Date.now() + seconds * 1000 });
      } else if (response.status === 400 || response.status === 401) {
        setFailure({ kind: "invalid", message: body?.error ?? "Invalid email or password." });
      } else {
        setFailure({ kind: "other", message: body?.error ?? `Sign-in failed (${response.status}). Please try again.` });
      }
    } catch {
      setFailure({ kind: "network", message: "Could not reach the server. Check your connection and try again." });
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <div className="login-panel card card-shadow">
        <div className="login-brand"><Logo size={26}/></div>

        {check === "checking" && (
          <div role="status" className="page-loading login-status"><RunDot/> Checking your session…</div>
        )}

        {check === "not-required" && (
          <div className="login-body">
            <h1 className="serif login-title">No sign-in needed</h1>
            <p className="login-sub">This workspace runs in demonstration mode. Everyone uses the same example workspace.</p>
            <a className="btn btn--primary login-submit" href="/">Open workspace</a>
          </div>
        )}

        {check === "ready" && (
          <form className="login-body" onSubmit={submit} noValidate={false} aria-busy={busy}>
            <div>
              <h1 className="serif login-title">Sign in</h1>
              <p className="login-sub">Use your company account to open your travel workspace.</p>
            </div>

            {sso && (
              <>
                <a className="btn btn--secondary login-submit login-sso" href={ssoHref(sso)} data-testid="sso-sign-in">
                  <Icon name="lock" size={14}/> Sign in with {sso.label}
                </a>
                <div className="login-or" aria-hidden="true"><span>or with your password</span></div>
              </>
            )}

            <label className="login-field">
              <span>Work email</span>
              <input
                className="input"
                type="email"
                name="email"
                autoComplete="username"
                required
                autoFocus
                disabled={busy}
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  // The limit is per account: a different email may be tried.
                  if (failure?.kind === "rate-limited") setFailure(null);
                }}
              />
            </label>
            <label className="login-field">
              <span>Password</span>
              <input
                className="input"
                type="password"
                name="password"
                autoComplete="current-password"
                required
                disabled={busy}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>

            {failure && (
              <div role="alert" className={`login-alert login-alert--${failure.kind}`}>
                <Icon name={failure.kind === "rate-limited" ? "clock" : failure.kind === "password-off" ? "lock" : "alert"} size={14}/>
                <div>
                  <strong>{failure.message}</strong>
                  {failure.kind === "rate-limited" && (
                    <span>{locked ? `You can try again in ${formatWait(waitSeconds)}.` : "You can try again now."}</span>
                  )}
                  {failure.kind === "invalid" && <span>Check the email and password, then try again.</span>}
                  {failure.kind === "password-off" && (sso ? <span>Use “Sign in with {sso.label}” above.</span> : <span>Ask your Safiri administrator how to sign in.</span>)}
                </div>
              </div>
            )}

            <button type="submit" className="btn btn--primary login-submit" disabled={busy || locked}>
              {busy ? <><RunDot color="currentColor"/> Signing in…</> : locked ? `Try again in ${formatWait(waitSeconds)}` : "Sign in"}
            </button>
            <p className="login-help">Forgot your password? Ask your Safiri administrator to reset it.</p>
          </form>
        )}
      </div>
      <p className="login-footnote">Inventory, bookings and payments in this workspace are simulated.</p>
    </main>
  );
}
