"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

interface DemoConfig {
  mode: "demo" | "live";
  liveConfigured?: boolean;
  baseDate?: string;
}

const DemoContext = createContext<DemoConfig>({ mode: "demo" });

export function DemoProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<DemoConfig>({ mode: "demo" });
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/demo", { signal: controller.signal })
      .then((r) => r.ok ? r.json() : Promise.reject(new Error("Configuration unavailable")))
      .then(setConfig)
      .catch(() => {});
    return () => controller.abort();
  }, []);
  return <DemoContext.Provider value={config}>{children}</DemoContext.Provider>;
}

export const useDemoConfig = () => useContext(DemoContext);

/** An API failure that keeps the HTTP status, so pages can tell "no access" from "try again". */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly field?: string) {
    super(message);
    this.name = "ApiError";
  }
}

/** Plain-language text for the 409 codes a person can act on. */
export const ROUTING_UNRESOLVED_MESSAGE =
  "This trip can't be sent for approval yet: no approver is set up for it. Ask your administrator to check the approval settings and your manager in Safiri.";
export const LAST_ADMIN_MESSAGE =
  "This would leave the organisation without an active administrator. Make someone else an administrator first.";

export function friendlyConflict(code: unknown): string | null {
  if (code === "approval_routing_unresolved") return ROUTING_UNRESOLVED_MESSAGE;
  if (code === "last_admin") return LAST_ADMIN_MESSAGE;
  return null;
}

export const NO_ACCESS_MESSAGE = "You don't have access to this. Ask the trip owner or your administrator if you need it.";

export const isForbidden = (error: unknown) => error instanceof ApiError && error.status === 403;

export async function apiJson<T = any>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = await response.json().catch(() => null);
  if (response.status === 403) throw new ApiError(data?.error && data.error !== "You do not have access to this resource." ? data.error : NO_ACCESS_MESSAGE, 403);
  if (!response.ok) {
    // A routing refusal the server can explain (round 11 Y3) shows its own reason.
    const message = (response.status === 409 && (typeof data?.userMessage === "string" ? data.userMessage : friendlyConflict(data?.code))) || data?.error || `Request failed (${response.status}). Please try again.`;
    throw new ApiError(message, response.status, typeof data?.code === "string" ? data.code : undefined, typeof data?.field === "string" ? data.field : undefined);
  }
  if (!data) throw new Error("The server returned an empty response. Please try again.");
  return data;
}
