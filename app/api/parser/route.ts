/**
 * SafiriDSL parser endpoint.
 *
 * POST { text: "...DSL string..." }
 *   → { nodes, links, actions, plain }
 *
 * Lets the frontend (or any other AI runtime) hand raw LLM text in and
 * receive the structured render tree + extracted side-effects.
 */

import { extractActions, extractLinks, flattenDSL, parseDSL } from "@/lib/parser/dsl";

export const runtime = "nodejs";

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { text?: string } | null;
  if (typeof body?.text !== "string") {
    return new Response("text required", { status: 400 });
  }
  const nodes = parseDSL(body.text);
  return Response.json({
    nodes,
    links: extractLinks(nodes),
    actions: extractActions(nodes),
    plain: flattenDSL(nodes),
  });
}
