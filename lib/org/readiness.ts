/**
 * Pilot readiness (round 12, O4): one read-only list an administrator works
 * through before real people use Safiri. Each line has a status and, when it
 * is not "ok", what to do in words.
 *
 *   status: "ok" | "warning" (works, but check) | "action" (fix before the
 *   pilot) | "unknown" (Safiri cannot see it from inside the application)
 *   ready: true when no line is "action".
 *
 * Backups are made outside the application (npm run backup, or the backup
 * service in docker compose), so Safiri only sees them when
 * SAFIRI_BACKUP_DIR names the folder they are written to; it then reads the
 * newest `safiri-backup-<UTC time>` directory's manifest. Whether they are
 * scheduled cannot be seen: two backups less than 26 hours apart, the newest
 * under 26 hours old, is taken as "daily".
 *
 * Nothing here writes, except sendTestEmail (POST .../test-email), which
 * queues one e-mail to the administrator and audits it.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { User } from "../db/schema";
import { appendAudit, db } from "../db/store";
import { getAuthMode, getNotifyConfig, getPublicUrl } from "../server/config";
import { ssoStatus } from "../auth/oidc/config";
import { passwordSignInFor } from "../auth/oidc/policy";
import { dataKeyStatus } from "../profile/crypto";
import { consentCurrent } from "../profile";
import { queuePersonEmail } from "./outbox";

export type CheckStatus = "ok" | "warning" | "action" | "unknown";
export interface ReadinessCheck {
  id: string;
  title: string;
  status: CheckStatus;
  /** What Safiri found, in words. */
  detail: string;
  /** What to do; null when nothing. */
  action: string | null;
  /** People the line is about (at most 25), when it is about people. */
  people?: Array<{ id: string; name: string; reason: string }>;
  /** Total behind `people` (the list is cut at 25). */
  count?: number;
}

export const TEST_EMAIL_KIND = "test-email";
const DAY_MS = 86_400_000;
const name = (user: User) => `${user.firstName} ${user.lastName}`;
const ageWords = (ms: number) => (ms < 3_600_000 ? "less than an hour" : ms < DAY_MS * 2 ? `${Math.round(ms / 3_600_000)} hours` : `${Math.round(ms / DAY_MS)} days`);

async function backupCheck(now: number): Promise<ReadinessCheck> {
  const base = { id: "backups", title: "Backups" };
  const dir = process.env.SAFIRI_BACKUP_DIR?.trim();
  const how = "Schedule `npm run backup -- --out <folder>` (or the docker compose backup service) daily, keep the data key apart from the backups, and try a restore once (docs/OPERATIONS.zh-CN.md, section 4).";
  if (!dir) return { ...base, status: "unknown", detail: "Safiri cannot see your backups: SAFIRI_BACKUP_DIR is not set.", action: `${how} Then set SAFIRI_BACKUP_DIR to that folder so this check can see the latest one.` };
  let names: string[];
  try { names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && /^safiri-backup-\d{8}T\d{6}Z$/.test(e.name)).map((e) => e.name).sort(); }
  catch { return { ...base, status: "action", detail: "The folder in SAFIRI_BACKUP_DIR cannot be read by the application.", action: "Check the path and that the application may read it (read-only is enough)." }; }
  if (!names.length) return { ...base, status: "action", detail: "No backup has been made in the folder SAFIRI_BACKUP_DIR names.", action: how };
  const times: number[] = [];
  for (const entry of names.slice(-2)) {
    let at = NaN;
    try { at = Date.parse((JSON.parse(await readFile(join(dir, entry, "manifest.json"), "utf8")) as { createdAt?: string }).createdAt ?? ""); } catch { at = NaN; }
    if (!Number.isFinite(at)) { const s = entry.slice(14); at = Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`); }
    times.push(at);
  }
  const latest = times[times.length - 1];
  const age = now - latest;
  const daily = times.length === 2 && latest - times[0] < 26 * 3_600_000;
  const detail = `The latest backup is ${ageWords(age)} old (${new Date(latest).toISOString().slice(0, 16).replace("T", " ")} UTC); ${names.length} in the folder.`;
  if (age > 7 * DAY_MS) return { ...base, status: "action", detail, action: `Backups have stopped. ${how}` };
  if (age > 26 * 3_600_000 || !daily) return { ...base, status: "warning", detail: `${detail}${daily ? "" : " There is no sign yet of a daily schedule."}`, action: how };
  return { ...base, status: "ok", detail: `${detail} They look daily.`, action: null };
}

function mailCheck(orgId: string): ReadinessCheck {
  const base = { id: "mail", title: "E-mail delivery" };
  let transport: string;
  try { transport = getNotifyConfig().transport.kind; } catch (error) {
    return { ...base, status: "action", detail: `The mail settings are invalid: ${(error as Error).message}`, action: "Correct SMTP_URL / SMTP_FROM / SMTP_TLS and restart." };
  }
  if (transport !== "smtp") return { ...base, status: "action", detail: "No mail server is configured: e-mails are only written to the log, nobody receives them.", action: "Set SMTP_URL, SMTP_PASSWORD and SMTP_FROM (docs/NOTIFICATIONS.zh-CN.md), restart, then send a test message from this page." };
  const test = (db.state.notificationOutbox ?? []).filter((row) => row.orgId === orgId && (row.kind as string) === TEST_EMAIL_KIND).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!test) return { ...base, status: "action", detail: "A mail server is configured; no test message has been sent.", action: "Send a test message to yourself and check it arrives (and not in spam)." };
  if (test.status === "sent" && test.transport === "smtp") return { ...base, status: "ok", detail: `The test message to ${test.to} was accepted by the mail server on ${test.sentAt?.slice(0, 16).replace("T", " ")} UTC.`, action: null };
  if (test.status === "failed") return { ...base, status: "action", detail: `The test message to ${test.to} failed: ${test.lastError ?? "no reason recorded"}.`, action: "Check the mail server settings, then send another test message." };
  if (test.status === "suppressed") return { ...base, status: "action", detail: `The test message to ${test.to} was held back by SAFIRI_NOTIFY_ALLOWLIST.`, action: "Add your address (or your domain) to SAFIRI_NOTIFY_ALLOWLIST, or remove the allow-list for the pilot." };
  return { ...base, status: "warning", detail: `The test message to ${test.to} is waiting to be sent (${test.status}).`, action: "Make sure the notification worker runs (it sends the outbox), then reload this page." };
}

function people(list: Array<{ user: User; reason: string }>) {
  return { people: list.slice(0, 25).map(({ user, reason }) => ({ id: user.id, name: name(user), reason })), count: list.length };
}

/** The readiness list for the administrator's organisation. */
export async function pilotReadiness(admin: User, now = Date.now()) {
  const orgId = admin.orgId;
  const org = db.state.organizations.find((o) => o.id === orgId)!;
  const active = db.state.users.filter((u) => u.orgId === orgId && !u.deactivatedAt);
  const activeIds = new Set(active.map((u) => u.id));
  const checks: ReadinessCheck[] = [];

  // Sign-in
  const sso = ssoStatus();
  const passwords = passwordSignInFor(orgId);
  if (getAuthMode() !== "required") checks.push({ id: "sign-in", title: "Sign-in", status: "action", detail: "Safiri runs with demonstration sign-in: anyone can act as anyone.", action: "Set SAFIRI_AUTH_MODE=required for the pilot." });
  else if (sso.enabled) checks.push({ id: "sign-in", title: "Sign-in", status: "ok", detail: `Single sign-on with ${sso.config.label} for ${sso.config.allowedDomains.join(", ")}; password sign-in: ${passwords === "allowed" ? "still allowed for everyone" : passwords === "administrators" ? "administrators only" : "off"}.`, action: passwords === "allowed" ? "Optional: restrict password sign-in to administrators (Sign-in settings)." : null });
  else if (sso.configured) checks.push({ id: "sign-in", title: "Sign-in", status: "action", detail: `Single sign-on is set up but not working: ${sso.problem}`, action: "Fix the SAFIRI_OIDC_* settings and restart; until then everyone signs in with a password." });
  else checks.push({ id: "sign-in", title: "Sign-in", status: "warning", detail: "Everyone signs in with a password (no single sign-on).", action: "Fine for a small pilot. For Google Workspace or Microsoft Entra, set SAFIRI_OIDC_ISSUER, _CLIENT_ID, _CLIENT_SECRET and _ALLOWED_DOMAINS." });

  checks.push(mailCheck(orgId));
  checks.push(await backupCheck(now));

  // Public URL
  let url: string | null = null;
  let urlError: string | null = null;
  try { url = getPublicUrl(); } catch (error) { urlError = (error as Error).message; }
  checks.push(urlError ? { id: "public-url", title: "Site address", status: "action", detail: urlError, action: "Correct SAFIRI_PUBLIC_URL and restart." }
    : !url ? { id: "public-url", title: "Site address", status: "action", detail: "SAFIRI_PUBLIC_URL is not set: e-mails carry no links and single sign-on cannot work.", action: "Set SAFIRI_PUBLIC_URL to the https address people open, e.g. https://safiri.example.co.za." }
    : !url.startsWith("https://") ? { id: "public-url", title: "Site address", status: "warning", detail: `${url} is not https: sign-in cookies are not marked secure.`, action: "Serve Safiri over https and set SAFIRI_PUBLIC_URL to the https address." }
    : { id: "public-url", title: "Site address", status: "ok", detail: `E-mail links open ${url}.`, action: null });

  // Data key
  const key = dataKeyStatus();
  checks.push(key.available && !key.development
    ? { id: "data-key", title: "Data key for document details", status: "ok", detail: `Configured (key id ${key.keyId}).`, action: null }
    : { id: "data-key", title: "Data key for document details", status: "action", detail: "SAFIRI_DATA_KEY is not set: passport numbers and dates of birth cannot be stored.", action: "Generate a key (docs/OPERATIONS.zh-CN.md), set SAFIRI_DATA_KEY and keep a copy apart from the backups." });

  // Privacy notice
  const travellers = active.filter((u) => u.role !== "admin" || u.profile);
  const notAccepted = travellers.filter((u) => !consentCurrent(u.profile)).map((user) => ({ user, reason: user.profile?.consent?.withdrawnAt ? "withdrew consent" : user.profile?.consent ? "accepted an older notice" : "has not accepted the notice" }));
  checks.push(notAccepted.length
    ? { id: "privacy-notice", title: "Privacy notice", status: "warning", detail: `${notAccepted.length} of ${travellers.length} people have not accepted the current privacy notice, so their document details cannot be stored yet.`, action: "Ask them to open My profile, read the notice and accept it (or send a document-collection link from their trip).", ...people(notAccepted) }
    : { id: "privacy-notice", title: "Privacy notice", status: "ok", detail: `All ${travellers.length} people accepted the current notice.`, action: null });

  // Approvers
  const policy = org.approvalPolicy;
  const fallback = policy?.noManagerApproverId && activeIds.has(policy.noManagerApproverId) ? policy.noManagerApproverId : null;
  const noApprover = active.filter((u) => u.role !== "admin").flatMap((user) => {
    if (user.managerId && activeIds.has(user.managerId)) return [];
    if (user.managerId) return [{ user, reason: fallback ? "manager is deactivated (the fallback approver decides)" : "manager is deactivated" }];
    return fallback ? [] : [{ user, reason: "no manager and no approver for people without one" }];
  });
  const blocking = noApprover.filter((entry) => !entry.reason.includes("fallback"));
  checks.push(blocking.length
    ? { id: "approvers", title: "Everyone has an approver", status: "action", detail: `${blocking.length} people have nobody to approve their trips.`, action: "Give them an active manager (People), or set the approver for people without a manager (Approval policy).", ...people(noApprover) }
    : noApprover.length
      ? { id: "approvers", title: "Everyone has an approver", status: "warning", detail: `${noApprover.length} people have a deactivated manager; the fallback approver decides for them.`, action: "Give them their current manager (People).", ...people(noApprover) }
      : { id: "approvers", title: "Everyone has an approver", status: "ok", detail: "Every active person has an active manager or the fallback approver.", action: null });

  // Base city
  const noBase = org.defaultBaseCity ? [] : active.filter((u) => u.role !== "admin" && !u.baseCity).map((user) => ({ user, reason: "no base city" }));
  checks.push(noBase.length
    ? { id: "base-city", title: "Everyone has a base city", status: "action", detail: `${noBase.length} people have no base city and the organisation has no default, so every request asks where they leave from.`, action: "Set the organisation's default base city (Organisation), or each person's base city (People).", ...people(noBase) }
    : { id: "base-city", title: "Everyone has a base city", status: "ok", detail: org.defaultBaseCity ? `People without one leave from the organisation's default (${org.defaultBaseCity}).` : "Every active person has a base city.", action: null });

  // Travel desk
  const desk = active.filter((u) => u.travelDesk);
  checks.push(desk.length
    ? { id: "travel-desk", title: "Travel desk", status: "ok", detail: `${desk.map(name).join(", ")} ${desk.length === 1 ? "issues" : "issue"} tickets.`, action: desk.length === 1 ? "Optional: give a second person the permission for holidays and sick days." : null }
    : { id: "travel-desk", title: "Travel desk", status: "action", detail: "Nobody has the travel-desk permission, so booked trips are never ticketed.", action: "Give the people who issue tickets the travel-desk permission (People → the person → Travel desk)." });

  return { generatedAt: new Date(now).toISOString(), ready: !checks.some((c) => c.status === "action"), counts: { ok: checks.filter((c) => c.status === "ok").length, warning: checks.filter((c) => c.status === "warning").length, action: checks.filter((c) => c.status === "action").length, unknown: checks.filter((c) => c.status === "unknown").length }, checks };
}

/** Queues one test e-mail to the administrator. Call inside db.tx. */
export function sendTestEmail(admin: User) {
  const entry = appendAudit({ orgId: admin.orgId, actorId: admin.id, actorKind: "human", action: "admin:test-email:queued", subjectKind: "notification", subjectId: admin.id, payload: { to: admin.email } });
  const queued = queuePersonEmail({
    orgId: admin.orgId, entry, recipientId: admin.id, kind: TEST_EMAIL_KIND, tripId: "", at: new Date(),
    subject: "Safiri test message",
    paragraphs: ["This is a test message from Safiri's pilot readiness page. If you can read it, e-mail delivery works.", "Nothing needs doing."],
    link: "admin-readiness",
  });
  return { queued, to: admin.email };
}
