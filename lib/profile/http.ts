/** Shared request handling for /api/profile/*. */
import { db } from "../db/store";
import type { User } from "../db/schema";
import { actorIdFor, type ActorContext } from "../auth/access";
import { readObject } from "../auth/admin";
import { DataKeyMissingError, dataKeyStatus, ownerProfileView, ProfileError, PROFILE_NOTICE } from "./index";

const NO_STORE = { "Cache-Control": "no-store" };
export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

/**
 * Whose profile: the session user in required mode; in demo mode the
 * presentation role named by `actorId` (query or body), as other demo routes do.
 */
export function selfFor(ctx: ActorContext, demoActorId: unknown): User | Response {
  if (ctx.required) return ctx.user;
  const id = actorIdFor(ctx, demoActorId);
  if (!id) return json({ error: "actorId required in demonstration mode." }, 400);
  const user = db.state.users.find((candidate) => candidate.id === id);
  return user ?? json({ error: "user not found" }, 404);
}

export function ownerResponse(user: User) {
  return {
    profile: ownerProfileView(user),
    notice: PROFILE_NOTICE,
    dataKey: (({ available, development }) => ({ available, development }))(dataKeyStatus()),
  };
}

export function profileErrorResponse(error: unknown): Response {
  if (error instanceof ProfileError) return json({ error: error.message, code: error.code, ...(error.field ? { field: error.field } : {}) }, error.status);
  if (error instanceof DataKeyMissingError) return json({ error: error.message, code: error.code }, 503);
  throw error;
}

export { readObject };
