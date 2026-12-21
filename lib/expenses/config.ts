/**
 * Organisation expense-rule settings: on/off and thresholds per rule, stored
 * on the organisation record (optional, additive). Rules missing from the
 * stored settings use their defaults.
 */
import { db } from "../db/store";
import type { ExpenseRule, ExpenseRulesConfig, ParamSpec, RuleSetting } from "./types";
import { EXPENSE_RULES, ruleById } from "./rules";
import { nextUpdatedAt } from "../org/settings-version";

const organisation = (orgId: string) => db.state.organizations.find((org) => org.id === orgId);

/** Effective setting of every rule for an organisation. */
export function effectiveRuleSettings(orgId: string): Record<string, RuleSetting> {
  const stored = organisation(orgId)?.expenseRules?.rules ?? {};
  return Object.fromEntries(EXPENSE_RULES.map((rule) => {
    const saved = stored[rule.id];
    return [rule.id, {
      enabled: typeof saved?.enabled === "boolean" ? saved.enabled : rule.defaultEnabled,
      params: { ...structuredClone(rule.defaults), ...(saved?.params ?? {}) },
    }];
  }));
}

/** Public description of the rules with this organisation's settings. */
export function rulesView(orgId: string) {
  const settings = effectiveRuleSettings(orgId);
  const stored = organisation(orgId)?.expenseRules;
  return {
    rules: EXPENSE_RULES.map((rule) => ({
      id: rule.id,
      title: rule.title,
      description: rule.description,
      severity: rule.severity,
      suggestedAction: rule.action,
      enabled: settings[rule.id].enabled,
      params: settings[rule.id].params,
      defaults: { enabled: rule.defaultEnabled, params: rule.defaults },
      paramTypes: rule.params,
      source: rule.source,
      needsFinanceConfirmation: rule.needsFinanceConfirmation ?? null,
    })),
    updatedAt: stored?.updatedAt ?? null,
    updatedBy: stored?.updatedBy ?? null,
  };
}

function paramError(rule: ExpenseRule, key: string, spec: ParamSpec | undefined, value: unknown): string | null {
  const field = `rules.${rule.id}.params.${key}`;
  if (!spec) return `Unknown parameter: ${field}.`;
  if (spec.type === "number") {
    return typeof value === "number" && Number.isFinite(value) && value >= spec.min && value <= spec.max
      ? null : `${field} must be a number from ${spec.min} to ${spec.max}.`;
  }
  if (spec.type === "boolean") return typeof value === "boolean" ? null : `${field} must be true or false.`;
  if (!Array.isArray(value) || value.length > spec.maxItems ||
      value.some((item) => typeof item !== "string" || !item.trim() || item.length > spec.maxLength)) {
    return `${field} must be a list of at most ${spec.maxItems} words of 1–${spec.maxLength} characters.`;
  }
  return null;
}

/**
 * Apply a PATCH body { rules: { [id]: { enabled?, params? } } }.
 * Returns the changes (from/to per rule) or a 400 message. Call inside db.tx.
 */
export function applyRulesPatch(orgId: string, body: Record<string, unknown>, adminId: string):
  { error: string } | { changes: Record<string, { from: RuleSetting; to: RuleSetting }> } {
  const extra = Object.keys(body).find((key) => key !== "rules");
  if (extra) return { error: `Unknown field: ${extra}.` };
  const patch = body.rules;
  if (!patch || typeof patch !== "object" || Array.isArray(patch) || Object.keys(patch).length === 0) {
    return { error: "rules must be an object of rule id → { enabled?, params? }." };
  }
  const current = effectiveRuleSettings(orgId);
  const next = structuredClone(current);
  for (const [id, change] of Object.entries(patch as Record<string, unknown>)) {
    const rule = ruleById(id);
    if (!rule) return { error: `Unknown rule: ${id}.` };
    if (!change || typeof change !== "object" || Array.isArray(change)) return { error: `rules.${id} must be an object.` };
    const entry = change as Record<string, unknown>;
    const extraKey = Object.keys(entry).find((key) => key !== "enabled" && key !== "params");
    if (extraKey) return { error: `Unknown field: rules.${id}.${extraKey}.` };
    if (Object.keys(entry).length === 0) return { error: `rules.${id} changes nothing.` };
    if (entry.enabled !== undefined) {
      if (typeof entry.enabled !== "boolean") return { error: `rules.${id}.enabled must be true or false.` };
      next[id].enabled = entry.enabled;
    }
    if (entry.params !== undefined) {
      if (!entry.params || typeof entry.params !== "object" || Array.isArray(entry.params)) return { error: `rules.${id}.params must be an object.` };
      for (const [key, value] of Object.entries(entry.params as Record<string, unknown>)) {
        const problem = paramError(rule, key, rule.params[key], value);
        if (problem) return { error: problem };
        next[id].params[key] = Array.isArray(value) ? value.map((item) => String(item).trim()) : value;
      }
    }
  }
  const changes: Record<string, { from: RuleSetting; to: RuleSetting }> = {};
  for (const id of Object.keys(next)) {
    if (JSON.stringify(current[id]) !== JSON.stringify(next[id])) changes[id] = { from: current[id], to: next[id] };
  }
  if (Object.keys(changes).length > 0) {
    const org = organisation(orgId);
    if (!org) return { error: "organisation not found" };
    const config: ExpenseRulesConfig = { rules: next, updatedAt: nextUpdatedAt(org.expenseRules?.updatedAt), updatedBy: adminId };
    org.expenseRules = config;
  }
  return { changes };
}
