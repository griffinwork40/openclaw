/**
 * Tool: warp_ask
 *
 * Runs a prompt through Warp's agent via the `oz` CLI, parsing the streaming
 * NDJSON output. This gives access to all 40+ models available on the Warp
 * platform (Claude, GPT, Gemini, etc.) with full agentic capabilities.
 */

import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import { Type } from "@sinclair/typebox";
import { execFile } from "node:child_process";
import { resolveOzBin } from "../client.js";
import { aggregateOzEvents, parseOzEvents } from "../ndjson.js";

/** Default timeout for oz agent run (5 minutes) */
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

const parameters = Type.Object({
  prompt: Type.String({ description: "The prompt/question to send to the Warp agent" }),
  model: Type.Optional(
    Type.String({
      description:
        "Model ID (e.g. claude-4-5-sonnet, gpt-5-3-codex, gemini-3-pro). Uses default if omitted",
    }),
  ),
  conversation_id: Type.Optional(
    Type.String({ description: "Continue a previous conversation by ID" }),
  ),
});

type Params = {
  prompt: string;
  model?: string;
  conversation_id?: string;
};

/**
 * Spawn `oz agent run` and collect its NDJSON output.
 */
export function runOzAgent(params: {
  prompt: string;
  model?: string;
  conversationId?: string;
  timeoutMs?: number;
  ozBin?: string;
}): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const bin = params.ozBin ?? resolveOzBin();
  const args = ["agent", "run", "--prompt", params.prompt, "--output-format", "json"];

  if (params.model) {
    args.push("--model", params.model);
  }
  if (params.conversationId) {
    args.push("--conversation", params.conversationId);
  }

  const timeout = params.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && !stdout) {
        reject(new Error(`oz agent run failed: ${error.message}\nstderr: ${stderr}`));
        return;
      }
      // oz may exit non-zero but still produce useful output
      resolve({
        stdout: stdout ?? "",
        stderr: stderr ?? "",
        exitCode: error ? ((error as NodeJS.ErrnoException & { code?: number }).code ?? 1) : 0,
      });
    });
  });
}

export function createWarpAskTool(): AgentTool<Params, unknown> {
  return {
    name: "warp_ask",
    description:
      "Send a prompt to Warp's agent and get a response. The Warp agent has access to " +
      "shell commands, file editing, code search, web search, and MCP tools. Supports " +
      "40+ models including Claude 4.6 Opus, GPT-5.3 Codex, Gemini 3 Pro, and more. " +
      "Use conversation_id from a previous call to continue a multi-turn conversation.",
    parameters,
    async execute(_callId: string, params: Params): Promise<AgentToolResult<unknown>> {
      const { stdout } = await runOzAgent({
        prompt: params.prompt,
        model: params.model,
        conversationId: params.conversation_id,
      });

      const events = parseOzEvents(stdout);
      const result = aggregateOzEvents(events);

      const output = {
        text: result.text.trim(),
        conversation_id: result.conversationId,
        tool_calls_count: result.toolCalls.length,
        tool_calls: result.toolCalls.map((tc) => ({
          tool: tc.tool,
          ...(tc.command ? { command: tc.command } : {}),
        })),
      };

      return {
        content: [{ type: "text", text: output.text || "(no output)" }],
        details: output,
      };
    },
  };
}
