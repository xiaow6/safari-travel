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

export async function apiJson<T = any>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || `Request failed (${response.status}). Please try again.`);
  if (!data) throw new Error("The server returned an empty response. Please try again.");
  return data;
}
