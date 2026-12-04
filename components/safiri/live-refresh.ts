"use client";

/**
 * Keep a page current while other people act: reload when the window gains
 * focus or the tab becomes visible, every `intervalMs` while the tab is
 * visible (never while it is hidden), and when the person clicks the nav
 * item of the page they are already on (requestRefresh).
 */

import { useEffect, useRef, useState } from "react";

export const REFRESH_EVENT = "safiri:refresh";
export const LIVE_REFRESH_MS = 10_000;

/** Ask the open page to reload its data (re-clicking the current nav item). */
export const requestRefresh = () => window.dispatchEvent(new Event(REFRESH_EVENT));

export function useLiveRefresh(refresh: () => void, { intervalMs = LIVE_REFRESH_MS, enabled = true }: { intervalMs?: number; enabled?: boolean } = {}) {
  const ref = useRef(refresh);
  ref.current = refresh;
  useEffect(() => {
    if (!enabled) return;
    const visible = () => document.visibilityState === "visible";
    const whenVisible = () => { if (visible()) ref.current(); };
    const always = () => ref.current();
    window.addEventListener("focus", whenVisible);
    document.addEventListener("visibilitychange", whenVisible);
    window.addEventListener(REFRESH_EVENT, always);
    const timer = window.setInterval(whenVisible, intervalMs);
    return () => {
      window.removeEventListener("focus", whenVisible);
      document.removeEventListener("visibilitychange", whenVisible);
      window.removeEventListener(REFRESH_EVENT, always);
      window.clearInterval(timer);
    };
  }, [enabled, intervalMs]);
}

/** A counter that goes up on each live refresh; add it to a load effect's dependencies. */
export function useLiveTick(options?: { intervalMs?: number; enabled?: boolean }): number {
  const [tick, setTick] = useState(0);
  useLiveRefresh(() => setTick((n) => n + 1), options);
  return tick;
}
