"use client";

import { Fragment, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Chip, Icon } from "./atoms";
import {
  formatValue,
  resolveDataPath,
  type DSLNode,
} from "@/lib/parser/dsl";

export interface SafiriDSLRendererProps {
  disabled?: boolean;
  /** Transcript only: actions are not rendered and choices show just their prompt. */
  readOnly?: boolean;
  nodes: DSLNode[];
  /** Bound data slots for `<safiri:data path="…"/>` resolution. */
  context?: unknown;
  /** Navigate within the app. */
  onLink?: (to: string) => void;
  /** Invoke a backend action. */
  onAction?: (call: string, subject: string, label: string) => void;
  /** Resolve a `<safiri:choice>` selection. */
  onChoose?: (prompt: string, value: string) => void;
  /** Stage-authoritative tones per action call, e.g. {"approve":"primary","decline":"danger"}.
   *  Unknown calls fall back to primary. */
  actionTones?: Record<string, "primary" | "secondary" | "danger">;
}

/** Renders a SafiriDSL tree as interactive React. */
export function SafiriDSLRenderer({
  nodes,
  context,
  onLink,
  onAction,
  onChoose,
  actionTones,
  disabled,
  readOnly,
}: SafiriDSLRendererProps) {
  return <Renderer nodes={nodes} context={context} onLink={onLink} onAction={onAction} onChoose={onChoose} actionTones={actionTones} disabled={disabled} readOnly={readOnly} />;
}

function Renderer({
  nodes,
  context,
  onLink,
  onAction,
  onChoose,
  actionTones,
  disabled,
  readOnly,
}: SafiriDSLRendererProps): ReactNode {
  return (
    <>
      {nodes.map((n, i) => (
        <Fragment key={i}>{renderNode(n, { context, onLink, onAction, onChoose, actionTones, disabled, readOnly })}</Fragment>
      ))}
    </>
  );
}

type Ctx = Omit<SafiriDSLRendererProps, "nodes"> & { actionTones?: SafiriDSLRendererProps["actionTones"] };

function renderNode(n: DSLNode, ctx: Ctx): ReactNode {
  switch (n.type) {
    case "text":
      return n.value;
    case "linebreak":
      return <br />;
    case "bold":
      return <strong style={{ color: "var(--text-strong)" }}><Renderer nodes={n.children} {...ctx} /></strong>;
    case "italic":
      return <em><Renderer nodes={n.children} {...ctx} /></em>;
    case "code":
      return (
        <code
          className="mono"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            borderRadius: 4,
            padding: "1px 6px",
            fontSize: "0.9em",
          }}
        >
          {n.value}
        </code>
      );
    case "link": {
      const onClick = (e: ReactMouseEvent) => {
        e.preventDefault();
        // No handler installed → silent no-op. Better than logging into the
        // console where the user can't see it.
        if (ctx.onLink) ctx.onLink(n.to);
      };
      return (
        <a
          data-testid="dsl-link"
          data-target={n.to}
          onClick={onClick}
          style={{
            color: "var(--brand)",
            cursor: "pointer",
            textDecoration: "underline",
            textDecorationThickness: 1,
            textUnderlineOffset: 2,
          }}
        >
          <Renderer nodes={n.children} {...ctx} />
        </a>
      );
    }
    case "action": {
      if (ctx.readOnly) return null;
      const tone = ctx.actionTones?.[n.call] ?? "primary";
      const cls =
        tone === "primary" ? "btn btn--primary" :
        tone === "danger" ? "btn btn--ghost" :
        "btn btn--secondary";
      return (
        <button
          className={cls}
          disabled={ctx.disabled || !ctx.onAction}
          data-testid="dsl-action"
          data-call={n.call}
          data-subject={n.subject}
          style={{
            fontSize: 12,
            padding: "5px 12px",
            margin: "2px 4px 2px 0",
            ...(tone === "danger" ? { color: "var(--rose)" } : {}),
          }}
          onClick={() => ctx.onAction?.(n.call, n.subject, n.label)}
        >
          <Icon name={tone === "danger" ? "x" : tone === "primary" ? "sparkle" : "check"} size={11} /> {n.label}
        </button>
      );
    }
    case "data": {
      const v = resolveDataPath(ctx.context, n.path);
      // If the path doesn't resolve, hide the slot rather than rendering "—".
      // Bad AI output should never produce visible em-dashes in narrative text.
      if (v == null || v === "") {
        if (typeof console !== "undefined") {
          console.warn(`safiri:data path unresolved: ${n.path}`);
        }
        return null;
      }
      return (
        <span
          className="mono tnum"
          data-testid="dsl-data"
          data-path={n.path}
          style={{ color: "var(--text-strong)" }}
        >
          {formatValue(v, n.format)}
        </span>
      );
    }
    case "badge":
      return (
        <Chip tone={n.tone}>
          <Renderer nodes={n.children} {...ctx} />
        </Chip>
      );
    case "card": {
      const tone: Record<string, { color: string; bg: string; icon: string }> = {
        confirmation: { color: "var(--savanna)", bg: "var(--savanna-tint)", icon: "check" },
        "policy-stamp": { color: "var(--savanna)", bg: "var(--savanna-tint)", icon: "shield" },
        notification: { color: "var(--indigo)", bg: "var(--indigo-tint)", icon: "mail" },
        warning: { color: "var(--rose)", bg: "var(--rose-tint)", icon: "alert" },
        info: { color: "var(--brand)", bg: "var(--brand-tint)", icon: "info" },
        "tool-output": { color: "var(--brand)", bg: "var(--brand-tint)", icon: "tool" },
      };
      const t = tone[n.kind] ?? tone["tool-output"];
      return (
        <div
          data-testid="dsl-card"
          data-kind={n.kind}
          style={{
            margin: "12px 0",
            padding: 14,
            background: t.bg,
            border: `1px solid var(--border)`,
            borderLeft: `3px solid ${t.color}`,
            borderRadius: 10,
          }}
        >
          {n.title && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                marginBottom: 8,
                color: t.color,
              }}
            >
              <Icon name={t.icon} size={14} color={t.color} />
              <span style={{ fontSize: 13, fontWeight: 500, color: "var(--text-strong)" }}>{n.title}</span>
            </div>
          )}
          <div style={{ fontSize: 13, color: "var(--text-2)", lineHeight: 1.55 }}>
            <Renderer nodes={n.children} {...ctx} />
          </div>
        </div>
      );
    }
    case "choice":
      return (
        <div
          data-testid="dsl-choice"
          data-prompt={n.prompt}
          style={{
            margin: "12px 0",
            padding: 14,
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            borderRadius: 10,
          }}
        >
          <div style={{ fontSize: 13, color: "var(--text-strong)", marginBottom: ctx.readOnly ? 0 : 10 }}>{n.prompt}</div>
          {!ctx.readOnly && <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {n.options.map((o) => (
              <button
                key={o.value}
                className="btn btn--secondary"
                disabled={ctx.disabled || !ctx.onChoose}
                data-testid="dsl-choice-option"
                data-value={o.value}
                onClick={() => ctx.onChoose?.(n.prompt, o.value)}
                style={{ fontSize: 12 }}
              >
                {o.label}
              </button>
            ))}
          </div>}
        </div>
      );
    case "agent":
      return (
        <span
          data-testid="dsl-agent"
          data-name={n.name}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            padding: "1px 6px",
            background: "var(--brand-tint)",
            border: "1px solid var(--brand-border)",
            borderRadius: 4,
            color: "var(--brand)",
            fontSize: 11,
            fontFamily: "var(--font-mono)",
          }}
        >
          <Icon name="bot" size={10} color="var(--brand)" />
          {n.name}
          {n.status !== "done" && (
            <span className="dot dot-pulse" style={{ background: "var(--brand)", width: 4, height: 4 }} />
          )}
          {n.children.length > 0 && (
            <span style={{ color: "var(--text-3)", marginLeft: 4 }}>
              <Renderer nodes={n.children} {...ctx} />
            </span>
          )}
        </span>
      );
    case "para":
      return (
        <p style={{ margin: "0 0 12px", color: "var(--text-2)" }}>
          <Renderer nodes={n.children} {...ctx} />
        </p>
      );
  }
}
