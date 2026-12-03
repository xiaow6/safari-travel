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
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export const NO_ACCESS_MESSAGE = "You don't have access to this. Ask the trip owner or your administrator if you need it.";

export const isForbidden = (error: unknown) => error instanceof ApiError && error.status === 403;

export async function apiJson<T = any>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = await response.json().catch(() => null);
  if (response.status === 403) throw new ApiError(data?.error && data.error !== "You do not have access to this resource." ? data.error : NO_ACCESS_MESSAGE, 403);
  if (!response.ok) throw new ApiError(data?.error || `Request failed (${response.status}). Please try again.`, response.status);
  if (!data) throw new Error("The server returned an empty response. Please try again.");
  return data;
}
