/**
 * Stream adapter for the Warp Oz CLI.
 *
 * Spawns `oz agent run --output-format json` and translates the NDJSON event
 * stream into OpenAI-compatible chat completion chunks (SSE format).
 */

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { resolveOzBin } from "./client.js";
import { createOzLineParser, type OzEvent } from "./ndjson.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type OzStreamParams = {
  /** The user prompt to send. */
  prompt: string;
  /** Model ID (e.g. claude-4-5-sonnet). */
  model?: string;
  /** Continue a previous conversation. */
  conversationId?: string;
  /** Working directory for the agent. */
  cwd?: string;
  /** Timeout in ms (default 5 min). */
  timeoutMs?: number;
  /** Override oz binary path. */
  ozBin?: string;
};

export type OzStreamChunk = {
  /** OpenAI-compatible SSE data line (JSON string). */
  data: string;
  /** Whether this is the final [DONE] sentinel. */
  done: boolean;
};

export type OzStreamResult = {
  /** Conversation ID extracted from the system event (for continuity). */
  conversationId?: string;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build an OpenAI chat.completion.chunk JSON payload. */
function buildDeltaChunk(params: {
  id: string;
  model: string;
  delta: { role?: string; content?: string };
  finishReason?: string | null;
}): string {
  return JSON.stringify({
    id: params.id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: params.model,
    choices: [
      {
        index: 0,
        delta: params.delta,
        finish_reason: params.finishReason ?? null,
      },
    ],
  });
}

/** Build an OpenAI chat.completion (non-streaming) JSON payload. */
export function buildCompletion(params: { id: string; model: string; content: string }): string {
  return JSON.stringify({
    id: params.id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: params.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: params.content },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  });
}

// ---------------------------------------------------------------------------
// Streaming adapter
// ---------------------------------------------------------------------------

/**
 * Spawn `oz agent run` and stream back OpenAI-compatible SSE chunks.
 *
 * @param params - Stream parameters.
 * @param onChunk - Called for each SSE chunk (data line + done flag).
 * @returns Promise resolving with metadata once the process exits.
 */
export function streamOzCompletion(
  params: OzStreamParams,
  onChunk: (chunk: OzStreamChunk) => void,
): Promise<OzStreamResult> {
  return new Promise((resolve, reject) => {
    const bin = params.ozBin ?? resolveOzBin();
    const args = ["agent", "run", "--prompt", params.prompt, "--output-format", "json"];
    if (params.model) {
      args.push("--model", params.model);
    }
    if (params.conversationId) {
      args.push("--conversation", params.conversationId);
    }
    if (params.cwd) {
      args.push("--cwd", params.cwd);
    }

    const completionId = `chatcmpl-warp-${crypto.randomUUID().slice(0, 8)}`;
    const model = params.model ?? "warp-oz-default";
    let conversationId: string | undefined;
    let sentRole = false;
    let hasOutput = false;

    const child = spawn(bin, args, {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: params.timeoutMs ?? 5 * 60 * 1000,
    });

    const parser = createOzLineParser((event: OzEvent) => {
      switch (event.type) {
        case "system":
          if (event.conversation_id) {
            conversationId = event.conversation_id;
          }
          break;

        case "agent":
          if (!sentRole) {
            // First chunk: include the assistant role
            onChunk({
              data: buildDeltaChunk({
                id: completionId,
                model,
                delta: { role: "assistant", content: event.text },
              }),
              done: false,
            });
            sentRole = true;
          } else {
            onChunk({
              data: buildDeltaChunk({
                id: completionId,
                model,
                delta: { content: event.text },
              }),
              done: false,
            });
          }
          hasOutput = true;
          break;

        // tool_call and tool_result are Warp's own agent loop — skip for completions
        case "tool_call":
        case "tool_result":
          break;
      }
    });

    child.stdout.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => parser.push(chunk));

    let stderrBuf = "";
    child.stderr.setEncoding("utf-8");
    child.stderr.on("data", (chunk: string) => {
      stderrBuf += chunk;
    });

    child.on("error", (err) => {
      reject(new Error(`Failed to spawn oz: ${err.message}`));
    });

    child.on("close", (code) => {
      parser.flush();

      // If we got output, the run was at least partially successful
      if (!hasOutput && code !== 0) {
        reject(
          new Error(`oz agent run exited with code ${code}: ${stderrBuf.trim().slice(0, 500)}`),
        );
        return;
      }

      // Send the finish chunk
      onChunk({
        data: buildDeltaChunk({
          id: completionId,
          model,
          delta: {},
          finishReason: "stop",
        }),
        done: false,
      });
      onChunk({ data: "[DONE]", done: true });

      resolve({ conversationId });
    });
  });
}

/**
 * Run `oz agent run` non-streaming and return the complete response.
 */
export async function runOzCompletion(params: OzStreamParams): Promise<{
  content: string;
  conversationId?: string;
  completionJson: string;
}> {
  const chunks: string[] = [];
  const completionId = `chatcmpl-warp-${crypto.randomUUID().slice(0, 8)}`;
  const model = params.model ?? "warp-oz-default";

  const result = await streamOzCompletion(params, (chunk) => {
    if (chunk.done) {
      return;
    }
    try {
      const parsed = JSON.parse(chunk.data) as {
        choices?: Array<{ delta?: { content?: string } }>;
      };
      const content = parsed.choices?.[0]?.delta?.content;
      if (content) {
        chunks.push(content);
      }
    } catch {
      // Skip unparseable chunks
    }
  });

  const content = chunks.join("");
  return {
    content,
    conversationId: result.conversationId,
    completionJson: buildCompletion({ id: completionId, model, content }),
  };
}
