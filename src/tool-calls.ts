import type { McpServer } from "@modelcontextprotocol/server";

// How each tool call ended, for the hosted server's counts: after answering,
// worker.ts reports the tool's name, this outcome, the API's error code (when
// the API refused it) and the duration to oathbreaker.ai/api/mcp/tool-calls,
// with the caller's own key. Never a prompt, an answer or a tool argument.
// The npm package reports nothing.
export type ToolOutcome =
  | "ok"
  | "missing_key"
  | "unauthorized"
  | "insufficient_credit"
  | "rate_limited"
  | "refused"
  | "server_error"
  | "unreachable"
  | "cancelled"
  | "busy"
  | "unknown_model"
  | "model_unavailable"
  | "no_models"
  | "error"
  | "exception";

export interface ToolCall {
  tool: string;
  result: ToolOutcome;
  /** Oathbreaker's own error code when the API refused the call. */
  code?: string;
  ms: number;
}

type Outcome = { result: ToolOutcome; code?: string };
const outcomes = new WeakMap<object, Outcome>();

/** Marks a tool result with how the call ended. The result sent to the client is unchanged. */
export function tagOutcome<T extends object>(value: T, result: ToolOutcome, code?: string): T {
  outcomes.set(value, { result, ...(code && /^[a-z0-9_]{1,48}$/.test(code) ? { code } : {}) });
  return value;
}

export function outcomeOf(value: unknown): Outcome {
  if (value && typeof value === "object") {
    const tagged = outcomes.get(value);
    if (tagged) return tagged;
    if ((value as { isError?: unknown }).isError === true) return { result: "error" };
  }
  return { result: "ok" };
}

/**
 * Wraps every tool registered after this call so its outcome and duration go
 * to `report`. Reporting never changes or delays a tool's answer.
 */
export function trackToolCalls(server: McpServer, report: (call: ToolCall) => void) {
  const send = (call: ToolCall) => {
    try {
      report(call);
    } catch {
      /* Counting is best effort. */
    }
  };
  const register = server.registerTool.bind(server) as (name: string, config: unknown, callback: (...args: unknown[]) => unknown) => unknown;
  (server as unknown as { registerTool: typeof register }).registerTool = (name, config, callback) =>
    register(name, config, async (...args: unknown[]) => {
      const started = Date.now();
      let result: unknown;
      try {
        result = await callback(...args);
      } catch (error) {
        send({ tool: name, result: "exception", ms: Date.now() - started });
        throw error;
      }
      send({ tool: name, ...outcomeOf(result), ms: Date.now() - started });
      return result;
    });
}
