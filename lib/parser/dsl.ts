/**
 * SafiriDSL — the AI Output Parser.
 *
 * Why this exists:
 *   LLMs emit text. People need pages, buttons, and confirmations.
 *   Safiri is AI-native, so every agent's reply must compile down to:
 *     (1) a human-readable narrative
 *     (2) navigable links into the real app
 *     (3) callable actions that hit the backend
 *     (4) data slots that pull live values from API responses
 *
 * The DSL is a strict subset of XML-style tags embedded in markdown.
 * The agent is *told* (via the system prompt in lib/agents/prompts.ts)
 * to emit these tags. The parser converts them into a tree of nodes
 * that React can render. Unknown tags fall through as plain text so a
 * misbehaving model can never break the UI.
 *
 * Tag vocabulary (kept small on purpose):
 *
 *   <safiri:link to="/trips/SF-29481">Cape Town trip</safiri:link>
 *     → navigable link inside the app
 *
 *   <safiri:action call="approve" subject="TRV-29481" label="Approve" />
 *     → button that POSTs /api/actions/{call} with {subject}
 *
 *   <safiri:data path="trip.totalZar" format="zar" />
 *     → live value pulled from the bound context, formatted per `format`
 *
 *   <safiri:card kind="confirmation" title="Booked">…</safiri:card>
 *     → tinted card with optional badges (rendered by SafiriDSLRenderer)
 *
 *   <safiri:badge tone="rose">Over policy</safiri:badge>
 *     → coloured chip
 *
 *   <safiri:choice prompt="Was this a business expense?"
 *                  options="yes:business,no:personal" />
 *     → inline yes/no the user can resolve
 *
 *   <safiri:agent name="Booking-04A" status="done">used 6 tools</safiri:agent>
 *     → AI working indicator
 *
 * Anything outside tags is normal markdown. **bold** and inline code work
 * via a tiny markdown renderer below — full markdown isn't needed for
 * agent output and we don't want to ship a heavy parser.
 */

export type DSLNode =
  | { type: "text"; value: string }
  | { type: "para"; children: DSLNode[] }
  | { type: "bold"; children: DSLNode[] }
  | { type: "italic"; children: DSLNode[] }
  | { type: "code"; value: string }
  | { type: "linebreak" }
  | { type: "link"; to: string; children: DSLNode[] }
  | { type: "action"; call: string; subject: string; label: string }
  | { type: "data"; path: string; format?: string }
  | { type: "card"; kind: string; title?: string; children: DSLNode[] }
  | { type: "badge"; tone?: string; children: DSLNode[] }
  | { type: "choice"; prompt: string; options: { value: string; label: string }[] }
  | { type: "agent"; name: string; status: string; children: DSLNode[] };

// IMPORTANT: these are read-only patterns. We instantiate a fresh RegExp
// inside every call so recursive parses don't trample each other's lastIndex.
//
// The tag pattern matches either a self-closing tag (<safiri:foo attrs/>)
// OR a paired tag (<safiri:foo attrs>inner</safiri:foo>). Group 3 is the
// inner content when paired, undefined when self-closing.
const SAFIRI_TAG_SRC = /<safiri:(\w+)([^>]*?)(?:\/>|>([\s\S]*?)<\/safiri:\1>)/g
  .source;
const ATTR_SRC = /(\w+)="([^"]*)"/g.source;

function parseAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const ATTR = new RegExp(ATTR_SRC, "g");
  let m: RegExpExecArray | null;
  while ((m = ATTR.exec(raw))) out[m[1]] = m[2];
  return out;
}

function parseInline(text: string): DSLNode[] {
  // **bold** *italic* `code` — minimal markdown for AI narrative.
  const nodes: DSLNode[] = [];
  const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\n)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push({ type: "text", value: text.slice(last, m.index) });
    if (m[2]) nodes.push({ type: "bold", children: [{ type: "text", value: m[2] }] });
    else if (m[3]) nodes.push({ type: "italic", children: [{ type: "text", value: m[3] }] });
    else if (m[4]) nodes.push({ type: "code", value: m[4] });
    else if (m[0] === "\n") nodes.push({ type: "linebreak" });
    last = m.index + m[0].length;
  }
  if (last < text.length) nodes.push({ type: "text", value: text.slice(last) });
  return nodes;
}

export function parseDSL(input: string): DSLNode[] {
  const out: DSLNode[] = [];
  let cursor = 0;
  const SAFIRI_TAG = new RegExp(SAFIRI_TAG_SRC, "g");
  let m: RegExpExecArray | null;
  while ((m = SAFIRI_TAG.exec(input))) {
    const [whole, name, rawAttrs, inner] = m;
    const selfClosing = inner === undefined;
    if (m.index > cursor) {
      out.push(...parseInline(input.slice(cursor, m.index)));
    }
    const attrs = parseAttrs(rawAttrs);
    const innerNodes = selfClosing ? [] : parseInline(inner || "");
    switch (name) {
      case "link":
        out.push({ type: "link", to: attrs.to ?? "#", children: innerNodes });
        break;
      case "action":
        out.push({
          type: "action",
          call: attrs.call ?? "",
          subject: attrs.subject ?? "",
          label: attrs.label ?? (inner || ""),
        });
        break;
      case "data":
        out.push({ type: "data", path: attrs.path ?? "", format: attrs.format });
        break;
      case "card":
        out.push({
          type: "card",
          kind: attrs.kind ?? "tool-output",
          title: attrs.title,
          children: parseDSL(inner || ""),
        });
        break;
      case "badge":
        out.push({ type: "badge", tone: attrs.tone, children: innerNodes });
        break;
      case "choice": {
        const opts = (attrs.options ?? "").split(",")
          .map((p) => p.trim())
          .filter(Boolean)
          .map((p) => {
            const [value, label = value] = p.split(":");
            return { value, label };
          });
        out.push({ type: "choice", prompt: attrs.prompt ?? "", options: opts });
        break;
      }
      case "agent":
        out.push({
          type: "agent",
          name: attrs.name ?? "agent",
          status: attrs.status ?? "running",
          children: innerNodes,
        });
        break;
      default:
        // Unknown tag → fall back to raw text. The UI never breaks.
        out.push({ type: "text", value: whole });
    }
    cursor = m.index + whole.length;
  }
  if (cursor < input.length) {
    out.push(...parseInline(input.slice(cursor)));
  }
  return out;
}

/** Look up a dotted path in a context object. Returns undefined if missing. */
export function resolveDataPath(ctx: unknown, path: string): unknown {
  if (!path) return undefined;
  const parts = path.split(".");
  let cur: unknown = ctx;
  for (const p of parts) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

/** Format a resolved value per the DSL format hint.
 *  We hand-format numbers with ASCII spaces so output is predictable for
 *  tests and screen readers (locale APIs use non-breaking spaces). */
function thousands(n: number): string {
  const neg = n < 0 ? "-" : "";
  const s = Math.abs(Math.round(n)).toString();
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (i > 0 && (s.length - i) % 3 === 0) out += " ";
    out += s[i];
  }
  return neg + out;
}

export function formatValue(value: unknown, format?: string): string {
  if (value == null) return "—";
  switch (format) {
    case "zar":
      return typeof value === "number" ? `R ${thousands(value)}` : String(value);
    case "pct":
      return typeof value === "number" ? `${Math.round(value * 100)}%` : String(value);
    case "date":
      return typeof value === "string"
        ? new Date(value).toISOString().slice(0, 10)
        : String(value);
    case "count":
      return typeof value === "number" ? thousands(value) : String(value);
    default:
      return typeof value === "object" ? JSON.stringify(value) : String(value);
  }
}

/** Flatten the tree to plain text — used in tests and audit logs. */
export function flattenDSL(nodes: DSLNode[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case "text":
          return n.value;
        case "bold":
        case "italic":
          return flattenDSL(n.children);
        case "code":
          return n.value;
        case "linebreak":
          return "\n";
        case "link":
          return flattenDSL(n.children);
        case "action":
          return `[${n.label}]`;
        case "data":
          return `{${n.path}}`;
        case "card":
          return `${n.title ? n.title + ": " : ""}${flattenDSL(n.children)}`;
        case "badge":
          return flattenDSL(n.children);
        case "choice":
          return `${n.prompt} (${n.options.map((o) => o.value).join("/")})`;
        case "agent":
          return `[${n.name}] ${flattenDSL(n.children)}`;
      }
    })
    .join("");
}

/** Extract every action call from a DSL tree (for routing + tests). */
export function extractActions(nodes: DSLNode[]): Array<{ call: string; subject: string; label: string }> {
  const out: Array<{ call: string; subject: string; label: string }> = [];
  const walk = (ns: DSLNode[]) => {
    for (const n of ns) {
      if (n.type === "action") out.push({ call: n.call, subject: n.subject, label: n.label });
      else if ("children" in n && Array.isArray((n as unknown as { children: DSLNode[] }).children))
        walk((n as unknown as { children: DSLNode[] }).children);
    }
  };
  walk(nodes);
  return out;
}

/** Extract every link target (for routing + tests). */
export function extractLinks(nodes: DSLNode[]): string[] {
  const out: string[] = [];
  const walk = (ns: DSLNode[]) => {
    for (const n of ns) {
      if (n.type === "link") out.push(n.to);
      else if ("children" in n && Array.isArray((n as unknown as { children: DSLNode[] }).children))
        walk((n as unknown as { children: DSLNode[] }).children);
    }
  };
  walk(nodes);
  return out;
}
