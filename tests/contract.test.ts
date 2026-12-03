/**
 * Contract validator unit tests.
 *
 * For every stage in both pipelines, hand-craft a DSL string that should
 * pass the contract. If hand-crafted text can't pass, the contract is
 * over-specified — fix the spec before pointing GLM at it.
 *
 * Plus negative cases that prove the validator catches missing tags.
 */

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { parseDSL } from "../lib/parser/dsl";
import { validateAgainstContract, ContractViolationError } from "../lib/pipeline/contract-check";
import { ALL_STAGES, EXPENSE_PIPELINE, type StageSpec } from "../lib/pipeline/stages";

/** Build a minimal DSL string that satisfies the given stage's contract. */
function buildSatisfyingDSL(stage: StageSpec): string {
  const out: string[] = [];

  // Open a card if required.
  const wantsCard = stage.outputContract.requiredTags.includes("card");
  if (wantsCard) out.push(`<safiri:card kind="info" title="${stage.title}">`);

  // Body.
  out.push(`Stage ${stage.key} executed.`);

  // Data bindings.
  for (const b of stage.outputContract.dataBindings) {
    out.push(`<safiri:data path="${b.path}" format="${b.format}"/>`);
  }

  // Required tags other than card/data/action (handled separately).
  if (stage.outputContract.requiredTags.includes("badge")) {
    out.push(`<safiri:badge tone="savanna">Stage ${stage.key} OK</safiri:badge>`);
  }
  if (stage.outputContract.requiredTags.includes("link")) {
    out.push(`<safiri:link to="/trips/TEST">trip</safiri:link>`);
  }
  if (stage.outputContract.requiredTags.includes("choice")) {
    out.push(
      `<safiri:choice prompt="Was this business?" options="flag-business:Business,flag-personal:Personal"/>`,
    );
  }

  if (wantsCard) out.push(`</safiri:card>`);

  // Required actions.
  for (const a of stage.outputContract.requiredActions) {
    out.push(`<safiri:action call="${a}" subject="TRIP-TEST" label="${a}"/>`);
  }

  return out.join("\n");
}

// Approval branches may not all appear in the default booking progress bar.
// Validate every registered non-terminal booking stage, including those gates.
const expenseStageKeys = new Set(EXPENSE_PIPELINE.map((stage) => stage.key));
const bookingStages = Object.values(ALL_STAGES).filter((stage) =>
  stage.key !== "done" && stage.key !== "cancelled" && !expenseStageKeys.has(stage.key),
);

describe("Contract validator", () => {
  describe("Booking pipeline · every stage's contract is satisfiable", () => {
    for (const stage of bookingStages) {
      it(`stage="${stage.key}"`, () => {
        const dsl = buildSatisfyingDSL(stage);
        const nodes = parseDSL(dsl);
        const result = validateAgainstContract(nodes, stage.outputContract);
        assert.equal(
          result.ok,
          true,
          `Stage ${stage.key} contract is unsatisfiable: ` +
            `missingTags=${result.missingTags} missingActions=${result.missingActions} missingData=${result.missingData}\n` +
            `Generated DSL:\n${dsl}`,
        );
      });
    }
  });

  describe("Expense pipeline · every stage's contract is satisfiable", () => {
    for (const stage of EXPENSE_PIPELINE) {
      it(`stage="${stage.key}"`, () => {
        const dsl = buildSatisfyingDSL(stage);
        const nodes = parseDSL(dsl);
        const result = validateAgainstContract(nodes, stage.outputContract);
        assert.equal(
          result.ok,
          true,
          `Stage ${stage.key} contract is unsatisfiable.\nGenerated DSL:\n${dsl}`,
        );
      });
    }
  });

  describe("Negative cases — validator catches misses", () => {
    it("empty DSL fails every contract", () => {
      for (const stage of [...bookingStages, ...EXPENSE_PIPELINE]) {
        // A stage with no required tags + no required actions + no required data
        // would technically pass an empty DSL. Skip those.
        const empty = stage.outputContract.requiredTags.length === 0 &&
          stage.outputContract.requiredActions.length === 0 &&
          stage.outputContract.dataBindings.length === 0;
        if (empty) continue;
        const result = validateAgainstContract([], stage.outputContract);
        assert.equal(result.ok, false, `Stage ${stage.key} should reject empty DSL`);
      }
    });

    it("missing one required action is caught", () => {
      const stage = ALL_STAGES["plan"];
      // Build DSL but DROP confirm-plan action.
      const dsl = `<safiri:card kind="info" title="Plan"><safiri:data path="trip.totalZar" format="zar"/><safiri:data path="trip.destination" format="raw"/><safiri:badge tone="savanna">OK</safiri:badge></safiri:card>`;
      const result = validateAgainstContract(parseDSL(dsl), stage.outputContract);
      assert.equal(result.ok, false);
      assert.ok(result.missingActions.includes("confirm-plan"));
    });

    it("ContractViolationError carries the missing details", () => {
      try {
        const result = validateAgainstContract([], ALL_STAGES["plan"].outputContract);
        throw new ContractViolationError("plan", result);
      } catch (e) {
        assert.ok(e instanceof ContractViolationError);
        assert.equal((e as ContractViolationError).stage, "plan");
        assert.ok((e as ContractViolationError).message.includes("missing"));
      }
    });
  });
});
