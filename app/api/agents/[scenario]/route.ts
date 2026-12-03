/**
 * POST /api/agents/{scenario}
 * Generic scenario dispatcher. Lets the frontend run any registered
 * scenario (trip-planner, approval-decision, expense-reconcile,
 * assistant-chat).
 *
 * Body: { prompt: string, actorId?: string, existingTaskId?: string }
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { runAgent } from "@/lib/agents/runner";
import { SCENARIOS } from "@/lib/agents/scenarios";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(
  req: Request,
  ctx: { params: Promise<{ scenario: string }> },
) {
  ensureBooted();
  const { scenario } = await ctx.params;
  const def = SCENARIOS[scenario];
  if (!def) {
    return new Response(JSON.stringify({ error: `unknown scenario: ${scenario}` }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }
  const body = (await req.json().catch(() => null)) as {
    prompt?: string;
    actorId?: string;
    existingTaskId?: string;
  } | null;
  if (!body?.prompt) {
    return new Response(JSON.stringify({ error: "prompt required" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  const actorId = body.actorId ?? db.state.users[0]?.id ?? "USR-sipho";
  try {
    const result = await db.tx(() => runAgent({
      actorId,
      prompt: body.prompt!,
      scenario: def,
      existingTaskId: body.existingTaskId,
    }));
    return Response.json({
      taskId: result.task.id,
      scenario,
      dsl: result.dsl,
      nodes: result.nodes,
      toolCalls: result.toolCalls,
      transcript: result.transcript,
      truncated: result.truncated,
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message, scenario }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }
}
