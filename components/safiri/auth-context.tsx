"use client";

/**
 * Sign-in state for the workspace.
 *
 * The auth mode comes from GET /api/auth/me ("demo" or "required"); nothing
 * here assumes it. In demo mode the app behaves exactly as before. In
 * required mode the signed-in user drives the UI, any 401 from the API sends
 * the browser to /login, and demo-role hints are hidden.
 */

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Logo, RunDot } from "./atoms";

export type AuthMode = "demo" | "required";

export interface SessionUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  department?: string;
  tier?: number;
}

interface AuthState {
  authMode: AuthMode;
  user: SessionUser | null;
  /** True in required mode: the session decides who acts. */
  sessionRequired: boolean;
  /** Required mode: is this actor the signed-in user? Demo mode: always true. */
  isCurrentUser: (actorId?: string) => boolean;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  authMode: "demo",
  user: null,
  sessionRequired: false,
  isCurrentUser: () => true,
  signOut: async () => {},
});

export const useAuth = () => useContext(AuthContext);

const ROLE_LABELS: Record<string, string> = {
  employee: "Employee",
  manager: "Manager",
  director: "Director",
  executive: "Executive",
  travel_manager: "Travel manager",
  finance: "Finance",
  admin: "Administrator",
};
export const roleLabel = (role?: string) => (role ? ROLE_LABELS[role] ?? role : "");

export const LOGIN_PATH = "/login";

function goToLogin() {
  if (window.location.pathname !== LOGIN_PATH) window.location.assign(LOGIN_PATH);
}

let fetchGuardInstalled = false;

/** Any API 401 means the session is gone: send the browser to the sign-in page. */
function installFetchGuard() {
  if (fetchGuardInstalled || typeof window === "undefined") return;
  fetchGuardInstalled = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const response = await original(input, init);
    if (response.status === 401) {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(raw, window.location.href);
      if (url.origin === window.location.origin && url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/auth/login")) {
        goToLogin();
      }
    }
    return response;
  };
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; authMode: AuthMode; user: SessionUser | null };

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let dead = false;
    setState({ status: "loading" });
    fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as { authMode?: AuthMode; user?: SessionUser | null } | null;
        if (dead) return;
        if (!response.ok || !body?.authMode) throw new Error(`Could not check your session (${response.status}).`);
        // Signed out is { user: null } with 200; required mode then needs a sign-in.
        if (body.authMode === "required" && !body.user) {
          goToLogin();
          return;
        }
        if (body.authMode === "required") installFetchGuard();
        setState({ status: "ready", authMode: body.authMode, user: body.user ?? null });
      })
      .catch((error) => {
        if (!dead) setState({ status: "error", message: error instanceof Error ? error.message : "Could not reach the server." });
      });
    return () => { dead = true; };
  }, [attempt]);

  const signOut = useCallback(async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
    } finally {
      window.location.assign(LOGIN_PATH);
    }
  }, []);

  if (state.status !== "ready") {
    return (
      <div className="app-gate">
        <Logo size={26}/>
        {state.status === "loading"
          ? <div role="status" className="page-loading"><RunDot/> Opening your workspace…</div>
          : <div role="alert" className="page-error">
              <span>{state.message}</span>
              <button type="button" className="btn btn--secondary" onClick={() => setAttempt((n) => n + 1)}>Retry</button>
            </div>}
      </div>
    );
  }

  const sessionRequired = state.authMode === "required";
  const user = state.user;
  const value: AuthState = {
    authMode: state.authMode,
    user,
    sessionRequired,
    isCurrentUser: (actorId) => !sessionRequired || (!!actorId && actorId === user?.id),
    signOut,
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
