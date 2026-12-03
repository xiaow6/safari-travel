import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it } from "node:test";

import { db, verifyAuditChain } from "../lib/db/store";
import { seed } from "../lib/seed/seed";
import { runPattern, type PatternId } from "../lib/patterns/run";
import { extractActions, extractLinks, parseDSL } from "../lib/parser/dsl";

const ALL_PATTERNS: PatternId[] = ["01", "02", "03", "04", "05", "06"];

const promptFor: Record<PatternId, string> = {
  "01": "Quick day-trip to Durban tomorrow.",
  "02": "Need biz class to Lagos for AfCFTA.",
  "03": "Take 5 of my team to Cape Town for FSCA review.",
  "04": "Book Mandla to London next Tuesday, biz class.",
  "05": "FSCA moved to Fri — push my return.",
  "06": "Finalise expenses from last week's Joburg trip.",
};

beforeEach(() => {
  seed(42);
});

describe("Pattern executor — business flow smoke", () => {
  for (const p of ALL_PATTERNS) {
    it(`Pattern ${p} runs end-to-end and writes audit entries`, async () => {
      const before = db.state.auditLog.length;
      const run = await runPattern(p, {
        initiatorId: "USR-sipho",
        prompt: promptFor[p],
      });
      assert.equal(run.pattern, p);
      assert.ok(run.task);
      assert.ok(run.task.steps.length >= 3);
      assert.ok(db.state.auditLog.length > before);
      // Every step yielded parseable DSL.
      for (const s of run.parsedSteps) {
        assert.ok(s.nodes.length > 0);
      }
    });
  }

  it("All AI agent runs were recorded", async () => {
    for (const p of ALL_PATTERNS) {
      await runPattern(p, { initiatorId: "USR-sipho", prompt: promptFor[p] });
    }
    assert.ok(db.state.aiAgentRuns.length >= 6 * 3);
  });

  it("Audit chain stays intact after running all patterns", async () => {
    for (const p of ALL_PATTERNS) {
      await runPattern(p, { initiatorId: "USR-sipho", prompt: promptFor[p] });
    }
    assert.equal(verifyAuditChain(), -1);
  });

  it("Pattern 06 produces SARS-valid VAT invoices", async () => {
    await runPattern("06", { initiatorId: "USR-sipho", prompt: promptFor["06"] });
    const valid = db.state.vatInvoices.filter((v) => v.sarsValid);
    assert.ok(valid.length >= 1);
    const totalVat = valid.reduce((s, v) => s + v.vatZar, 0);
    assert.ok(totalVat > 0);
  });

  it("Pattern 03 creates a 5-traveller group trip", async () => {
    const run = await runPattern("03", {
      initiatorId: "USR-sipho",
      prompt: promptFor["03"],
    });
    assert.ok(run.trip);
    assert.equal(run.trip!.pattern, "03");
    assert.ok(run.trip!.travellerIds.length >= 4);
  });

  it("Every step's DSL parses without errors and contains at least one tag", async () => {
    for (const p of ALL_PATTERNS) {
      const run = await runPattern(p, {
        initiatorId: "USR-sipho",
        prompt: promptFor[p],
      });
      for (const s of run.parsedSteps) {
        // Every agent emission should include either a link, action, badge,
        // card, or data tag — that's the contract the renderer relies on.
        const nodes = parseDSL(s.dsl);
        const hasInteractive =
          extractLinks(nodes).length > 0 ||
          extractActions(nodes).length > 0 ||
          nodes.some((n) => n.type === "badge" || n.type === "card" || n.type === "choice" || n.type === "data");
        assert.ok(hasInteractive, `step ${s.idx} of pattern ${p} had no interactive DSL`);
      }
    }
  });
});

describe("Pattern executor — stress test (100 rounds)", () => {
  it("100 round trips across all 6 patterns: no crashes, audit chain intact", async () => {
    let failures = 0;
    const PER_ROUND = ALL_PATTERNS.length;
    const ROUNDS = 100;
    for (let i = 0; i < ROUNDS; i++) {
      try {
        const pattern = ALL_PATTERNS[i % PER_ROUND];
        const run = await runPattern(pattern, {
          initiatorId: "USR-sipho",
          prompt: `Round ${i}: ${promptFor[pattern]}`,
        });
        assert.ok(run.task);
      } catch (e) {
        failures += 1;
        console.error(`round ${i} failed`, e);
      }
    }
    assert.equal(failures, 0, `${failures} of ${ROUNDS} rounds failed`);
    assert.equal(verifyAuditChain(), -1, "audit chain broken after stress test");

    // Sanity: store grew as expected.
    assert.ok(db.state.aiTasks.length >= ROUNDS);
    assert.ok(db.state.trips.length >= ROUNDS);
    assert.ok(db.state.aiAgentRuns.length >= ROUNDS * 3);
  });
});
