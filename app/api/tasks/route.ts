import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";
import { runPattern, type PatternId } from "@/lib/patterns/run";

export const runtime = "nodejs";

export async function GET() {
  ensureBooted();
  return Response.json({ tasks: db.state.aiTasks });
}

export async function POST(req: Request) {
  ensureBooted();
  const body = (await req.json().catch(() => null)) as {
    pattern?: PatternId;
    initiatorId?: string;
    prompt?: string;
  } | null;
  if (!body?.pattern || !body.prompt) {
    return new Response("pattern and prompt required", { status: 400 });
  }
  const initiatorId = body.initiatorId ?? db.state.users[0]?.id;
  if (!initiatorId) {
    return new Response("no users seeded", { status: 500 });
  }
  const run = await db.tx(() =>
    runPattern(body.pattern!, {
      initiatorId,
      prompt: body.prompt!,
    }),
  );
  return Response.json({
    taskId: run.task.id,
    pattern: run.pattern,
    trip: run.trip,
    steps: run.parsedSteps,
  });
}
