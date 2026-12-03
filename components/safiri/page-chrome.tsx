"use client";

/** Shared header, loading and error states for the main work pages. */

import type { ReactNode } from "react";
import { Icon, RunDot } from "./atoms";
import { isForbidden } from "./demo-context";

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

/** Load failure. A 403 is final for this user, so it gets an explanation instead of Retry. */
export function PageError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const message = error instanceof Error ? error.message : String(error);
  if (isForbidden(error)) {
    return (
      <div role="alert" className="access-note" data-testid="no-access">
        <Icon name="lock" size={14}/>
        <div><strong>No access</strong><br/>{message}</div>
      </div>
    );
  }
  return (
    <div role="alert" className="page-error">
      <span>{message}</span>
      <button type="button" className="btn btn--secondary" onClick={onRetry}>Retry</button>
    </div>
  );
}
