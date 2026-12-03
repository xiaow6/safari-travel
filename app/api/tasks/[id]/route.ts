import { ensureBooted } from "@/lib/server/bootstrap";
import { db } from "@/lib/db/store";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  ensureBooted();
  const { id } = await ctx.params;
  const task = db.state.aiTasks.find((t) => t.id === id);
  if (!task) return new Response("not found", { status: 404 });
  return Response.json({ task });
}
