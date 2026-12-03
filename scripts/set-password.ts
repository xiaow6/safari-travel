/**
 * Set or replace the sign-in password of an existing user.
 *
 *   npx tsx scripts/set-password.ts <email-or-user-id>
 *
 * The password is read from SAFIRI_NEW_PASSWORD, or typed at a hidden prompt
 * (twice). It is never accepted as a command-line argument. Uses the same
 * store as the app (DATABASE_URL, or SAFIRI_DATA_FILE, default
 * .local/safiri-demo.json); stop the application first — one process per
 * data file or database (Postgres enforces it with an advisory lock). Existing sessions
 * of that user are revoked.
 */
import { appendAudit, db } from "../lib/db/store";
import { bootStore, shutdownStore } from "../lib/server/bootstrap";
import { hashPassword, validateNewPassword } from "../lib/auth/password";
import { revokeUserSessions } from "../lib/auth/session";

function readHidden(prompt: string): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) {
    return Promise.reject(new Error("No terminal for a hidden prompt. Set SAFIRI_NEW_PASSWORD instead."));
  }
  process.stdout.write(prompt);
  input.setRawMode(true);
  input.resume();
  input.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (error?: Error) => {
      input.setRawMode(false);
      input.pause();
      input.removeListener("data", onData);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const character of chunk) {
        if (character === "\r" || character === "\n" || character === "\u0004") return finish();
        if (character === "\u0003") return finish(new Error("Cancelled."));
        if (character === "\u007f" || character === "\b") value = value.slice(0, -1);
        else if (character >= " ") value += character;
      }
    };
    input.on("data", onData);
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0].startsWith("-")) {
    console.error("Usage: npx tsx scripts/set-password.ts <email-or-user-id>\nThe password comes from SAFIRI_NEW_PASSWORD or a hidden prompt.");
    process.exit(2);
  }
  const target = args[0].trim().toLowerCase();
  await bootStore();
  const user = db.state.users.find((candidate) => candidate.id.toLowerCase() === target || candidate.email.toLowerCase() === target);
  if (!user) throw new Error(`No user matches ${args[0]}.`);

  let password = process.env.SAFIRI_NEW_PASSWORD;
  if (password === undefined) {
    password = await readHidden(`New password for ${user.email}: `);
    const again = await readHidden("Repeat password: ");
    if (password !== again) throw new Error("Passwords do not match.");
  }
  const problem = validateNewPassword(password);
  if (problem) throw new Error(problem);

  const passwordHash = await hashPassword(password);
  await db.tx(() => {
    db.state.credentials ??= [];
    const existing = db.state.credentials.find((credential) => credential.userId === user.id);
    const updatedAt = new Date().toISOString();
    if (existing) Object.assign(existing, { passwordHash, updatedAt });
    else db.state.credentials.push({ userId: user.id, passwordHash, updatedAt });
    revokeUserSessions(user.id);
    appendAudit({
      orgId: user.orgId,
      actorId: "SYSTEM",
      actorKind: "system",
      action: "auth:password-set",
      subjectKind: "user",
      subjectId: user.id,
      payload: {},
    });
  });
  console.log(`Password set for ${user.email} (${user.id}, role ${user.role}). Existing sessions revoked.`);
}

main().then(() => shutdownStore()).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
