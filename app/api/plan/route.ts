/**
 * POST /api/plan
 * The headline AI feature. Takes a natural-language travel request, drives
 * the Trip Planner agent against the real Zhipu GLM endpoint, returns the
 * resulting task + parsed SafiriDSL tree.
 *
 * Body: { prompt: string, actorId?: string }
 *
 * Response: AgentRunResult (task, dsl, nodes, toolCalls, transcript, truncated)
 *           or { error: ... } with status 500 if GLM is unreachable.
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { runAgent } from "@/lib/agents/runner";
import { TRIP_PLANNER } from "@/lib/agents/scenarios";

export const runtime = "nodejs";
export const maxDuration = 300; // generous — model + tool loop can take a while

export async function POST(req: Request) {
  ensureBooted();
  const body = (await req.json().catch(() => null)) as {
    prompt?: string;
    actorId?: string;
  } | null;
  if (!body?.prompt || typeof body.prompt !== "string") {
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
      scenario: TRIP_PLANNER,
    }));
    return Response.json({
      taskId: result.task.id,
      scenario: TRIP_PLANNER.scenario,
      dsl: result.dsl,
      nodes: result.nodes,
      toolCalls: result.toolCalls,
      transcript: result.transcript,
      truncated: result.truncated,
    });
  } catch (e) {
    const err = e as Error;
    return new Response(
      JSON.stringify({ error: err.message, scenario: TRIP_PLANNER.scenario }),
      { status: 500, headers: { "content-type": "application/json" } },
    );
  }
}
