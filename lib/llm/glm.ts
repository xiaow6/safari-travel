/**
 * Zhipu GLM client.
 *
 * OpenAI-compatible chat completions API exposed by Zhipu at
 *   https://open.bigmodel.cn/api/paas/v4/chat/completions
 *
 * Supports:
 *   - plain chat()
 *   - chatWithTools() with the OpenAI tool-call schema (parallel tool calls)
 *   - chatStream() for SSE streaming
 *
 * The client is intentionally a thin wrapper: it does NOT do retries,
 * tool dispatch, or DSL parsing. That lives in lib/agents/runner.ts so
 * tool-use, audit logging, and prompt strategy are testable in isolation.
 */

import { getRuntimeMode } from "../server/config";

const DEFAULT_BASE = "https://open.bigmodel.cn/api/paas/v4/";

export interface GLMMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  /** OpenAI tool call format. */
  tool_calls?: GLMToolCall[];
  /** When role === "tool", the call id we're answering. */
  tool_call_id?: string;
  /** Optional name (for tool messages or named user turns). */
  name?: string;
}

export interface GLMToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string; // JSON-encoded
  };
}

export interface GLMToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>; // JSON Schema
  };
}

export interface GLMChoice {
  index: number;
  message: GLMMessage;
  finish_reason: "stop" | "tool_calls" | "length" | "content_filter" | string;
}

export interface GLMResponse {
  id: string;
  model: string;
  choices: GLMChoice[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export interface GLMRequestOptions {
  model?: string;
  temperature?: number;
  max_tokens?: number;
  tools?: GLMToolSchema[];
  tool_choice?: "auto" | "none" | { type: "function"; function: { name: string } };
  /** Server-side timeout (ms). */
  timeoutMs?: number;
}

export interface GLMConfig {
  apiKey: string;
  baseURL?: string;
  defaultModel?: string;
}

export class GLMClient {
  private apiKey: string;
  private baseURL: string;
  private defaultModel: string;

  constructor(cfg: GLMConfig) {
    this.apiKey = cfg.apiKey;
    this.baseURL = cfg.baseURL ?? DEFAULT_BASE;
    this.defaultModel = cfg.defaultModel ?? "glm-4-flash";
  }

  /** Single-turn or multi-turn chat. */
  async chat(messages: GLMMessage[], options: GLMRequestOptions = {}): Promise<GLMResponse> {
    // A direct client must respect the same boundary as getGLM(). Merely
    // having a credential in the environment cannot enable model traffic.
    if (getRuntimeMode().mode !== "live") {
      throw new GLMError("Live model calls are disabled in demo mode.", 403, "");
    }
    const body = {
      model: options.model ?? this.defaultModel,
      messages,
      temperature: options.temperature ?? 0.7,
      max_tokens: options.max_tokens ?? 2000,
      ...(options.tools ? { tools: options.tools } : {}),
      ...(options.tool_choice ? { tool_choice: options.tool_choice } : {}),
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 60_000);

    try {
      const r = await fetch(new URL("chat/completions", this.baseURL), {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await r.text();
      if (!r.ok) {
        throw new GLMError(`GLM ${r.status}: ${text.slice(0, 500)}`, r.status, text);
      }
      return JSON.parse(text) as GLMResponse;
    } finally {
      clearTimeout(timeout);
    }
  }

  /** Convenience: extract assistant message + any tool calls + plain text. */
  static parseAssistant(resp: GLMResponse): {
    text: string;
    toolCalls: GLMToolCall[];
    finishReason: string;
  } {
    const choice = resp.choices[0];
    if (!choice) return { text: "", toolCalls: [], finishReason: "stop" };
    return {
      text: typeof choice.message.content === "string" ? choice.message.content : "",
      toolCalls: choice.message.tool_calls ?? [],
      finishReason: choice.finish_reason ?? "stop",
    };
  }
}

export class GLMError extends Error {
  status: number;
  raw: string;
  constructor(message: string, status: number, raw: string) {
    super(message);
    this.status = status;
    this.raw = raw;
  }
}

let cached: GLMClient | null = null;

/** Lazy singleton: instantiate from env on first use. Returns null if unconfigured. */
export function getGLM(): GLMClient | null {
  if (getRuntimeMode().mode !== "live") return null;
  if (cached) return cached;
  const apiKey = process.env.ZHIPU_API_KEY;
  if (!apiKey) return null;
  cached = new GLMClient({
    apiKey,
    baseURL: process.env.ZHIPU_BASE_URL,
    defaultModel: process.env.ZHIPU_MODEL,
  });
  return cached;
}
