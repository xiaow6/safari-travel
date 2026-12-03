"use client";

/** Shared header, loading and error states for the main work pages. */

import type { ReactNode } from "react";
import { RunDot } from "./atoms";

export function PageHeader({ section, title, children }: { section: string; title: string; children?: ReactNode }) {
  return (
    <header className="page-header">
      <span className="section-label">{section}</span>
      <h1 className="page-title">{title}</h1>
      {children}
    </header>
  );
}

export function PageLoading({ label }: { label: string }) {
  return <div role="status" className="page-loading"><RunDot/> {label}</div>;
}

export function PageError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="page-error">
      <span>{message}</span>
      <button type="button" className="btn btn--secondary" onClick={onRetry}>Retry</button>
    </div>
  );
}
