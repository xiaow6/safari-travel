/**
 * Contract validator — pure function that takes parsed DSL nodes and an
 * OutputContract and reports what's missing.
 *
 * Used by:
 *   - The pipeline runner (lib/pipeline/runner.ts) before persisting an AI
 *     stage output. Hard fail = throw ContractViolationError.
 *   - Tests (tests/contract.test.ts) to prove every stage's contract is
 *     satisfiable by a hand-crafted DSL string before we point GLM at it.
 */

import { extractActions, extractLinks, type DSLNode } from "../parser/dsl";
import type { OutputContract } from "./stages";

export interface ContractCheckResult {
  ok: boolean;
  missingTags: string[];
  missingActions: string[];
  missingData: string[];
}

export function validateAgainstContract(
  nodes: DSLNode[],
  contract: OutputContract,
): ContractCheckResult {
  const presentTags = collectTags(nodes);
  const presentActions = new Set(extractActions(nodes).map((a) => a.call));
  const presentDataPaths = collectDataPaths(nodes);

  const missingTags = contract.requiredTags.filter((t) => !presentTags.has(t));
  const missingActions = contract.requiredActions.filter((a) => !presentActions.has(a));
  const missingData = contract.dataBindings
    .map((b) => b.path)
    .filter((p) => !presentDataPaths.has(p));

  return {
    ok: missingTags.length === 0 && missingActions.length === 0 && missingData.length === 0,
    missingTags,
    missingActions,
    missingData,
  };
}

function collectTags(nodes: DSLNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (ns: DSLNode[]) => {
    for (const n of ns) {
      // We only count semantically-meaningful tag types for the contract.
      if (n.type === "link") out.add("link");
      else if (n.type === "action") out.add("action");
      else if (n.type === "data") out.add("data");
      else if (n.type === "card") out.add("card");
      else if (n.type === "badge") out.add("badge");
      else if (n.type === "choice") out.add("choice");

      if ("children" in n && Array.isArray((n as { children?: DSLNode[] }).children)) {
        walk((n as { children: DSLNode[] }).children);
      }
    }
  };
  walk(nodes);
  return out;
}

function collectDataPaths(nodes: DSLNode[]): Set<string> {
  const out = new Set<string>();
  const walk = (ns: DSLNode[]) => {
    for (const n of ns) {
      if (n.type === "data") out.add(n.path);
      if ("children" in n && Array.isArray((n as { children?: DSLNode[] }).children)) {
        walk((n as { children: DSLNode[] }).children);
      }
    }
  };
  walk(nodes);
  return out;
}

export class ContractViolationError extends Error {
  stage: string;
  check: ContractCheckResult;
  constructor(stage: string, check: ContractCheckResult) {
    super(
      `Contract violation at stage "${stage}": ` +
        [
          check.missingTags.length ? `missing tags=[${check.missingTags.join(",")}]` : null,
          check.missingActions.length ? `missing actions=[${check.missingActions.join(",")}]` : null,
          check.missingData.length ? `missing data=[${check.missingData.join(",")}]` : null,
        ]
          .filter(Boolean)
          .join(" · "),
    );
    this.name = "ContractViolationError";
    this.stage = stage;
    this.check = check;
  }
}

/** Re-export used links extractor for the runner. */
export { extractLinks };
