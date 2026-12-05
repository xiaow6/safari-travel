/** Request helpers shared by the out-of-office routes. */
import { db } from "../db/store";
import type { User } from "../db/schema";
import type { ActorContext } from "../auth/access";
import { AbsenceError } from "./out-of-office";

const NO_STORE = { "Cache-Control": "no-store" };
export const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

/** The acting person: the session in required mode, the demonstration person otherwise. */
export function absenceActor(ctx: ActorContext, actorId: unknown): User | Response {
  if (ctx.required) return ctx.user;
  const user = typeof actorId === "string" ? db.state.users.find((candidate) => candidate.id === actorId) : undefined;
  return user ?? reply({ error: "actorId (the demonstration person) is required.", field: "actorId" }, 400);
}

export const absenceErrorResponse = (error: unknown) =>
  error instanceof AbsenceError ? reply({ error: error.message, code: error.code, ...(error.field ? { field: error.field } : {}) }, error.status) : null;

