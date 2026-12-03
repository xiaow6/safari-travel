/**
 * Agent workflow runner.
 *
 *           ┌───────────────────────────────────────────────────────┐
 *           │  scenario prompt + user message + tool schemas        │
 *           │                       ↓                               │
 *           │                  GLM /chat                            │
 *           │             ┌─────────┴──────────┐                    │
 *           │             ▼                    ▼                    │
 *           │    finish_reason=stop      finish_reason=tool_calls   │
 *           │    (assistant returns      (model wants to call       │
 *           │     SafiriDSL text)         a tool)                   │
 *           │             │                    │                    │
 *           │             │       per tool: callTool() → store /    │
 *           │             │       mock inventory / API response     │
 *           │             │              ↓                          │
 *           │             │       append role:"tool" msg            │
 *           │             │              ↓                          │
 *           │             │       loop back into /chat              │
 *           │             ▼                                         │
 *           │      final DSL text is parsed + returned to caller    │
 *           └───────────────────────────────────────────────────────┘
 *
 * Hard limits:
 *   - maxSteps  = 8   (default; matches spec §3 patterns 4-7 steps)
 *   - maxTokens cumulative budget — not enforced here yet, GLM accounts itself
 *
 * Every assistant turn and every tool result is recorded as an AiTaskStep
 * + AuditLogEntry. The final return shape (AgentRunResult) is what the
 * frontend's SafiriDSLRenderer consumes.
 */

import { appendAudit, db, newId } from "../db/store";
import type { AiTask, AiTaskStep, AiToolCall } from "../db/schema";
import { GLMError, GLMClient, getGLM, type GLMMessage } from "../llm/glm";
import { parseDSL, type DSLNode } from "../parser/dsl";
import { ALL_TOOLS, callTool, toolsAsSchema } from "./tools";
import { getRuntimeMode } from "../server/config";

export interface ScenarioPrompt {
  /** Display name in audit log + UI. */
  scenario: string;
  /** System prompt (with DSL primer embedded — see prompts.ts for the helper). */
  system: string;
  /** Tools the model is allowed to use this turn. Empty = no tool use. */
  tools: string[];
  /** Force the model to call this tool first (optional). */
  toolChoice?: { type: "function"; function: { name: string } } | "auto" | "none";
  /** Generation knobs. */
  model?: string;
  temperature?: number;
  max_tokens?: number;
  maxSteps?: number;
}

export interface AgentRunResult {
  task: AiTask;
  /** Final SafiriDSL string (the assistant's last text turn). */
  dsl: string;
  /** Parsed DSL tree, for the UI to render. */
  nodes: DSLNode[];
  /** Every tool call the agent made, in order. */
  toolCalls: AiToolCall[];
  /** Conversation transcript (system message stripped). */
  transcript: GLMMessage[];
  /** True if the model hit maxSteps without finishing. */
  truncated: boolean;
}

export interface RunOptions {
  actorId: string; // user driving the workflow (audit attribution)
  prompt: string; // user's natural-language message
  scenario: ScenarioPrompt;
  /** Reuse an existing task (e.g. continuing a paused plan). */
  existingTaskId?: string;
  /** Trip the tool calls should mutate (writeback tools). */
  tripId?: string;
}

/** Run a scenario end-to-end. Throws GLMError if Zhipu is unreachable or unauthed. */
export async function runAgent(opts: RunOptions): Promise<AgentRunResult> {
  if (getRuntimeMode().mode === "demo") return runLocalDemoReply(opts);
  const glm = getGLM();
  if (!glm) {
    throw new Error(
      "ZHIPU_API_KEY not configured. Set it in .env.local to enable the AI workflow.",
    );
  }
  return runAgentWith(glm, opts);
}

/** Legacy chat endpoints remain local too. The guided trip pipeline owns
 * all booking mutations; this response does not invent a second workflow.
 */
function runLocalDemoReply(opts: RunOptions): AgentRunResult {
  const task = opts.existingTaskId
    ? db.state.aiTasks.find((candidate) => candidate.id === opts.existingTaskId)
    : createTask(opts.scenario.scenario, opts.actorId, opts.prompt);
  if (!task) throw new Error("task not found");
  const zh = /[\u3400-\u9fff]/.test(opts.prompt);
  const dsl = zh
    ? '<safiri:card kind="info" title="固定演示模式">这里使用本地固定回复，没有调用大模型。请回到首页选择“Start guided demo”，依次演示行程建议、人工审批、模拟预订和费用核对。<safiri:link to="/">打开差旅工作台</safiri:link></safiri:card>'
    : '<safiri:card kind="info" title="Fixed demo mode">This is a fixed local response; no language model was called. Choose “Start guided demo” on the home page to walk through the proposal, human approval, simulated booking and expense reconciliation.<safiri:link to="/">Open travel workspace</safiri:link></safiri:card>';
  const nodes = parseDSL(dsl);
  task.steps.push({ idx: task.steps.length, title: "Local demo response", agent: opts.scenario.scenario, state: "done", aiSay: dsl, thought: "fixed local response", toolCalls: [], output: nodes });
  task.status = "completed";
  task.totalSteps = task.steps.length;
  task.currentStep = task.steps.length;
  task.updatedAt = new Date().toISOString();
  appendAudit({ orgId: task.orgId, actorId: opts.actorId, actorKind: "system", action: `agent:demo:${opts.scenario.scenario}`, subjectKind: "task", subjectId: task.id, payload: { mode: "demo", externalCalls: 0 } });
  return { task, dsl, nodes, toolCalls: [], transcript: [{ role: "user", content: opts.prompt }, { role: "assistant", content: dsl }], truncated: false };
}

/** Same as runAgent but accepts an explicit client (for tests / fakes). */
export async function runAgentWith(
  glm: GLMClient,
  opts: RunOptions,
): Promise<AgentRunResult> {
  const { scenario, prompt, actorId } = opts;
  const tools = toolsAsSchema(scenario.tools);
  const maxSteps = scenario.maxSteps ?? 8;

  // 1. Provision or load the task.
  const task = opts.existingTaskId
    ? db.state.aiTasks.find((t) => t.id === opts.existingTaskId)!
    : createTask(scenario.scenario, actorId, prompt);
  if (!task) throw new Error("could not create or find task");

  appendAudit({
    orgId: task.orgId,
    actorId,
    actorKind: "human",
    action: `agent:start:${scenario.scenario}`,
    subjectKind: "task",
    subjectId: task.id,
    payload: { prompt },
  });

  // 2. Build initial message list. The system prompt + the user turn.
  const messages: GLMMessage[] = [
    { role: "system", content: scenario.system },
    { role: "user", content: prompt },
  ];

  const toolCalls: AiToolCall[] = [];
  let truncated = false;
  let finalText = "";

  // 3. The tool-use loop.
  for (let step = 0; step < maxSteps; step++) {
    const resp = await glm.chat(messages, {
      model: scenario.model,
      temperature: scenario.temperature,
      max_tokens: scenario.max_tokens,
      tools: tools.length > 0 ? tools : undefined,
      tool_choice: tools.length > 0 ? scenario.toolChoice ?? "auto" : undefined,
    });
    const { text, toolCalls: calls, finishReason } = GLMClient.parseAssistant(resp);

    // Record the assistant turn (with any tool_calls) verbatim into the transcript.
    const assistantMsg: GLMMessage = {
      role: "assistant",
      content: text || null,
      ...(calls.length > 0 ? { tool_calls: calls } : {}),
    };
    messages.push(assistantMsg);

    // If the model produced a text turn, this is an intermediate or final answer.
    if (text) {
      const stepNodes = parseDSL(text);
      const taskStep: AiTaskStep = {
        idx: task.steps.length,
        title: `Assistant turn ${step + 1}`,
        agent: scenario.scenario,
        state: calls.length > 0 ? "running" : "done",
        aiSay: text,
        thought: `finish_reason=${finishReason}`,
        toolCalls: [],
        output: stepNodes,
      };
      task.steps.push(taskStep);
      task.updatedAt = new Date().toISOString();
      finalText = text;
    }

    // No tool calls → we're done.
    if (calls.length === 0) {
      break;
    }

    // Otherwise, run each tool call and append the results.
    for (const tc of calls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(tc.function.arguments || "{}");
      } catch {
        // GLM occasionally emits truncated JSON. Pass an empty arg set; the handler
        // will return a structured error which the model can then react to.
      }
      const exec = await callTool(tc.function.name, args, {
        actorId,
        taskId: task.id,
        tripId: opts.tripId,
      });

      const toolRecord: AiToolCall = {
        fn: tc.function.name,
        args,
        result: exec.result ?? { error: exec.error },
        ok: exec.ok,
        ms: exec.ms,
      };
      toolCalls.push(toolRecord);
      task.steps.push({
        idx: task.steps.length,
        title: `tool:${tc.function.name}`,
        agent: scenario.scenario,
        state: "done",
        aiSay: "",
        thought: exec.ok ? "tool ok" : `tool error: ${exec.error}`,
        toolCalls: [toolRecord],
        output: exec.result ?? { error: exec.error },
      });

      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify(exec.result ?? { error: exec.error }),
      });
    }

    // If the model said stop AND made tool calls in the same turn, we still loop
    // so it sees the results. finishReason=stop with tool_calls is unusual but
    // documented. We exit only when the assistant turn had no tool calls.
    if (step === maxSteps - 1) {
      truncated = true;
    }
  }

  task.status = "completed";
  task.totalSteps = task.steps.length;
  task.currentStep = task.steps.length;
  task.updatedAt = new Date().toISOString();

  appendAudit({
    orgId: task.orgId,
    actorId,
    actorKind: "ai",
    action: `agent:done:${scenario.scenario}`,
    subjectKind: "task",
    subjectId: task.id,
    payload: { toolCallCount: toolCalls.length, truncated },
  });

  return {
    task,
    dsl: finalText,
    nodes: parseDSL(finalText),
    toolCalls,
    transcript: messages.slice(1), // drop system prompt
    truncated,
  };
}

function createTask(scenario: string, actorId: string, prompt: string): AiTask {
  const actor = db.state.users.find((u) => u.id === actorId);
  const orgId = actor?.orgId ?? db.state.organizations[0]?.id ?? "ORG-default";
  const task: AiTask = {
    id: newId("TASK"),
    orgId,
    pattern: "01",
    initiatorId: actorId,
    userPrompt: prompt,
    status: "running",
    currentStep: 0,
    totalSteps: 0,
    steps: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  db.state.aiTasks.push(task);
  return task;
}

export { GLMError };
export { ALL_TOOLS };
