/**
 * Offline, server-free verification of tonight's work (Q2/Q4 + collect).
 * Runs the pipeline + collect helpers in-process via tsx — imports only
 * first-party lib code + node builtins, so it never touches Next's broken
 * require-hook. Deterministic mode = no GLM/network.
 *
 *   node --import tsx scripts/verify-tonight.ts
 */

import { db } from "../lib/db/store";
import { seed } from "../lib/seed/seed";
import { ZA_VAT_STANDARD_RATE, vatIncluded } from "../lib/tax/vat";
import { startTrip, advanceTrip } from "../lib/pipeline/runner";
import { ensureSessions, runOcr, submitSession, sessionsForTrip } from "../lib/collect/sessions";

let pass = 0, fail = 0;
function check(label: string, cond: boolean, detail = "") {
  (cond ? pass++ : fail++);
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? `  — ${detail}` : ""}`);
}

async function main() {
  seed();
  console.log(`\nseeded: ${db.state.users.length} users, ${db.state.organizations.length} orgs\n`);
  console.log("── Pipeline: start deterministic group trip ──");

  const trip = await startTrip(
    "Take 3 of my team to Cape Town next Tuesday for the FSCA review, 2 nights.",
    {
      initiatorId: "USR-mandla",
      deterministic: true,
      tripSeed: {
        destination: "Cape Town",
        travellerIds: ["USR-sipho", "USR-naledi", "USR-mandla"],
        startDate: "2026-06-02",
        endDate: "2026-06-04",
      } as never,
    },
  );
  check("startTrip returns a trip", Boolean(trip?.id), `id=${trip?.id}`);
  check("group has 3 travellers", trip.travellerIds.length === 3, JSON.stringify(trip.travellerIds));
  check("trip cascaded to a human gate (approve) or earlier", ["plan", "approve"].includes(trip.stage as string), `stage=${trip.stage}`);

  // Approve → cascade. Q2: with deterministic bookings the cart may match the
  // approved estimate (auto-forward) or stop at search (confirm-cart).
  console.log("\n── Q2: approve → auto-cascade ──");
  let advanced = trip;
  if (trip.stage === "approve") {
    advanced = await advanceTrip(trip.id, "approve", { actorId: "USR-mandla", deterministic: true });
    console.log(`   after approve: stage=${advanced.stage} status=${advanced.status} bookings=${advanced.bookings.length}`);
    check("approve advanced past approve", advanced.stage !== "approve", `stage=${advanced.stage}`);
    check("cascade reached a sane stage", ["search", "book", "pay", "distribute", "done"].includes(advanced.stage as string), `stage=${advanced.stage}`);
  } else {
    console.log(`   (trip stage is ${trip.stage}; skipping approve — deterministic brief may need clarify)`);
  }

  // ─────────────────────────────────────────────────────────────
  // Direct cascade tests (construct trip state, drive real ops).
  // ─────────────────────────────────────────────────────────────
  const orgId = db.state.organizations[0].id;
  let seq = 0;
  const mkTrip = (stage: string, bookings: any[], approvedCapZar: number, extra: any = {}) => {
    const now = new Date().toISOString();
    const total = bookings.reduce((s, b) => s + b.amountZar, 0);
    const t: any = {
      id: `TRIP-VERIFY-${++seq}`, orgId, pattern: "03", pipeline: "booking",
      ownerId: "USR-mandla", travellerIds: ["USR-mandla"], destination: "Cape Town",
      startDate: "2026-06-02", endDate: "2026-06-04", costCentreId: "",
      status: "approved", stage, stageOutputs: [], brief: { status: "complete" },
      approvedCapZar, totalZar: total, bookings, approvals: [],
      createdAt: now, updatedAt: now, ...extra,
    };
    db.state.trips.push(t);
    return t;
  };
  const flight = (amt: number, held = false) => ({
    kind: "flight", vendor: "FlySafair", amountZar: amt, vatZar: vatIncluded(amt, ZA_VAT_STANDARD_RATE),
    status: held ? "held" : "draft", metadata: {},
    ...(held ? { reference: "PNR-TEST01", heldUntil: new Date(Date.now() - 60_000).toISOString() } : {}),
  });

  // Q2 fast-forward: cart matches approved cap → confirm-cart auto-advances.
  console.log("\n── Q2: confirm-cart fast-forward (drift 0) ──");
  const t0 = mkTrip("search", [flight(9000)], 9000);
  const r0 = await advanceTrip(t0.id, "confirm-cart", { actorId: "USR-mandla", deterministic: true });
  console.log(`   confirm-cart → stage=${r0.stage} status=${r0.status}`);
  check("drift-0 cart cascades past search", ["pay", "distribute", "done"].includes(r0.stage as string), `stage=${r0.stage}`);
  // Hold is stamped at BOOK, then promoted held→confirmed at PAY (heldUntil persists).
  check("Q4: heldUntil stamped during BOOK (persists post-pay)", r0.bookings.every((b) => Boolean(b.heldUntil)), r0.bookings[0]?.heldUntil ?? "none");
  check("Q4: heldUntil ~24h out", Date.parse(r0.bookings[0].heldUntil!) - Date.now() > 23 * 3600_000, "");
  check("bookings confirmed after pay", r0.bookings.every((b) => b.status === "confirmed"), r0.bookings.map((b) => b.status).join(","));

  // Q2 gate-stop: cart drifted 3% from cap (within reapproval tol) → STOP at
  // search so the human eyeballs the actual cart.
  console.log("\n── Q2: confirm-cart gate-stop (drift 3%) ──");
  const t1 = mkTrip("search", [flight(9270)], 9000); // 3% over cap
  const r1 = await advanceTrip(t1.id, "re-search", { actorId: "USR-mandla", deterministic: true });
  console.log(`   re-search → stage=${r1.stage} (expected: search, gate held)`);
  check("drift-3% holds at search for human confirm", r1.stage === "search", `stage=${r1.stage}`);

  // Q4 sweep: a held booking expired while waiting → re-quote (reroute search).
  console.log("\n── Q4: expired-hold sweep on pay entry ──");
  const t2 = mkTrip("book", [flight(9000, true)], 9000);
  const r2 = await advanceTrip(t2.id, "advance-to-pay", { actorId: "USR-mandla", deterministic: true });
  console.log(`   advance-to-pay with expired hold → stage=${r2.stage} holdsExpired=${r2.holdsExpired}`);
  // Sweep reroutes pay→search to re-quote; the cascade then re-runs to the end,
  // so final stage is distribute. The proof the sweep fired: holdsExpired + audit.
  check("Q4 sweep fired on expired hold", r2.holdsExpired === true, String(r2.holdsExpired));
  check("expired-requote audited", db.state.auditLog.some((e) => e.action === "pipeline:holds:expired-requote"), "");
  check("no stale (past-dated) held booking remains", !r2.bookings.some((b) => b.status === "held" && Date.parse(b.heldUntil ?? "0") < Date.now()), "");

  // Collect feature.
  console.log("\n── Group collect: sessions + OCR (mock) + submit ──");
  const sessions = ensureSessions(advanced);
  check("ensureSessions creates one per traveller", sessions.length === advanced.travellerIds.length, `${sessions.length} sessions`);
  const target = sessions.find((s) => s.status === "pending");
  check("at least one pending session (no passport on file)", Boolean(target), target?.token ?? "none");

  if (target) {
    const ocr = await runOcr(target.token, "not-a-real-image"); // forces mock path
    check("runOcr returns extracted fields", ocr.ok && Boolean(ocr.extracted?.surname), JSON.stringify(ocr.extracted));
    const u = db.state.users.find((x) => x.id === target.travellerId)!;
    check("OCR surname matches traveller", ocr.extracted?.surname === u.lastName.toUpperCase(), `${ocr.extracted?.surname} vs ${u.lastName.toUpperCase()}`);

    const submitted = submitSession(target.token, ocr.extracted!, { dietary: "Halaal", seatPreference: "window" });
    check("submitSession ok", submitted.ok);
    check("traveller now has passportEnc", Boolean(u.passportEnc), u.passportEnc?.slice(0, 12));
    const after = sessionsForTrip(advanced.id).find((s) => s.token === target.token);
    check("session marked collected", after?.status === "collected", after?.status);
  }

  // Audit chain still intact.
  console.log("\n── Audit chain ──");
  const log = db.state.auditLog;
  let chainOk = true;
  for (let i = 1; i < log.length; i++) if (log[i].hashPrev !== log[i - 1].hash) chainOk = false;
  check("hash chain intact after all ops", chainOk, `${log.length} entries`);
  check("collect actions audited", log.some((e) => e.action.startsWith("collect:")), "");

  console.log(`\n${fail === 0 ? "🎉 ALL PASS" : "⚠️  SOME FAILED"} — ${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("💥 verification threw:", e);
  process.exit(1);
});
