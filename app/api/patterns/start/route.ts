/**
 * POST /api/patterns/start
 * Body: { patternId: "01" | "02" | ... | "06", actorId?: string, prompt?: string }
 * Response: { task, trip, spec }
 */

import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { startPattern } from "@/lib/patterns/engine";
import { PATTERNS, type PatternId } from "@/lib/patterns/spec";

export const runtime = "nodejs";

export async function POST(req: Request) {
  ensureBooted();
  const body = (await req.json().catch(() => null)) as {
    patternId?: PatternId;
    actorId?: string;
    prompt?: string;
  } | null;
  if (!body?.patternId || !PATTERNS[body.patternId]) {
    return new Response(JSON.stringify({ error: "valid patternId required" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  try {
    const result = await db.tx(() =>
      startPattern(body.patternId!, {
        initiatorId: body.actorId,
        prompt: body.prompt,
      }),
    );
    return Response.json({
      task: result.task,
      trip: result.trip,
      spec: PATTERNS[body.patternId!],
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }
}
