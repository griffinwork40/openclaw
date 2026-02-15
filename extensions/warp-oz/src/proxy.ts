/**
 * OpenAI-compatible HTTP proxy for Warp Oz.
 *
 * Exposes POST /v1/chat/completions and GET /v1/models, translating requests
 * into `oz agent run` subprocess calls. This lets pi-ai treat warp-oz as a
 * standard openai-completions provider with zero upstream changes.
 */

import { execFile } from "node:child_process";
import http from "node:http";
import { resolveOzBin } from "./client.js";
import { streamOzCompletion, runOzCompletion } from "./stream-adapter.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ChatMessage = {
  role: string;
  content: string;
};

type CompletionsRequestBody = {
  model?: string;
  messages?: ChatMessage[];
  stream?: boolean;
  max_tokens?: number;
};

// ---------------------------------------------------------------------------
// Conversation continuity store
// ---------------------------------------------------------------------------

/**
 * In-memory store mapping a session fingerprint to a conversation_id.
 * The fingerprint is derived from the message history hash so that
 * multi-turn conversations reuse the same oz conversation.
 */
const conversationStore = new Map<string, string>();

/** Evict old entries to prevent unbounded growth. */
const MAX_CONVERSATIONS = 256;

function storeConversationId(fingerprint: string, conversationId: string): void {
  if (conversationStore.size >= MAX_CONVERSATIONS) {
    // Evict the oldest entry
    const firstKey = conversationStore.keys().next().value;
    if (firstKey !== undefined) {
      conversationStore.delete(firstKey);
    }
  }
  conversationStore.set(fingerprint, conversationId);
}

/**
 * Build a fingerprint from the message history (excluding the last user message)
 * so that the same conversation thread maps to the same oz conversation.
 */
function buildConversationFingerprint(messages: ChatMessage[]): string {
  // Use all messages except the last to identify the conversation context
  const prior = messages.slice(0, -1);
  if (prior.length === 0) {
    return "";
  }
  const key = prior.map((m) => `${m.role}:${m.content}`).join("\n");
  // Simple hash — good enough for local session dedup
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  return `conv-${hash.toString(36)}`;
}

// ---------------------------------------------------------------------------
// Request parsing
// ---------------------------------------------------------------------------

function readRequestBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: string[] = [];
    req.setEncoding("utf-8");
    req.on("data", (chunk: string) => chunks.push(chunk));
    req.on("end", () => resolve(chunks.join("")));
    req.on("error", reject);
  });
}

function extractPromptFromMessages(messages: ChatMessage[]): string {
  // Use the last user message as the prompt
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user" && messages[i].content.trim()) {
      return messages[i].content;
    }
  }
  return messages[messages.length - 1]?.content ?? "";
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

async function handleCompletions(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const raw = await readRequestBody(req);
  let body: CompletionsRequestBody;
  try {
    body = JSON.parse(raw) as CompletionsRequestBody;
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
    return;
  }

  const messages = body.messages ?? [];
  if (messages.length === 0) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "messages array is required" } }));
    return;
  }

  const prompt = extractPromptFromMessages(messages);
  const model = body.model;
  const fingerprint = buildConversationFingerprint(messages);
  const conversationId = fingerprint ? conversationStore.get(fingerprint) : undefined;

  if (body.stream) {
    // --- Streaming response ---
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    try {
      const result = await streamOzCompletion({ prompt, model, conversationId }, (chunk) => {
        res.write(`data: ${chunk.data}\n\n`);
      });
      if (result.conversationId && fingerprint) {
        storeConversationId(fingerprint, result.conversationId);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Try to send error as SSE if headers already sent
      res.write(`data: ${JSON.stringify({ error: { message } })}\n\n`);
    }
    res.end();
  } else {
    // --- Non-streaming response ---
    try {
      const result = await runOzCompletion({ prompt, model, conversationId });
      if (result.conversationId && fingerprint) {
        storeConversationId(fingerprint, result.conversationId);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(result.completionJson);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message } }));
    }
  }
}

async function handleModels(_req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const bin = resolveOzBin();
  execFile(
    bin,
    ["model", "list", "--output-format", "json"],
    { timeout: 15_000 },
    (err, stdout) => {
      if (err || !stdout.trim()) {
        // Fallback: return our known model list
        const fallbackModels = [
          "claude-4-6-opus-max",
          "claude-4-5-sonnet",
          "gpt-5-3-codex",
          "gemini-3-pro",
          "auto-genius",
        ];
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: fallbackModels.map((id) => ({
              id,
              object: "model",
              created: Math.floor(Date.now() / 1000),
              owned_by: "warp",
            })),
          }),
        );
        return;
      }

      // Try to parse oz model list output and convert to OpenAI format
      try {
        const parsed = JSON.parse(stdout) as
          | Array<{ id?: string; name?: string }>
          | { models?: Array<{ id?: string; name?: string }> };
        const models = Array.isArray(parsed) ? parsed : (parsed.models ?? []);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: models.map((m) => ({
              id: m.id ?? m.name ?? "unknown",
              object: "model",
              created: Math.floor(Date.now() / 1000),
              owned_by: "warp",
            })),
          }),
        );
      } catch {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [] }));
      }
    },
  );
}

// ---------------------------------------------------------------------------
// Server lifecycle
// ---------------------------------------------------------------------------

export type WarpOzProxyServer = {
  /** The bound port. */
  port: number;
  /** Base URL for provider config (e.g. http://127.0.0.1:18790/v1). */
  baseUrl: string;
  /** Shut down the server. */
  close: () => Promise<void>;
};

/**
 * Start the OpenAI-compatible proxy server.
 *
 * @param preferredPort - Port to bind to (0 = auto-assign).
 * @returns Server handle with the resolved port and base URL.
 */
export function startWarpOzProxy(preferredPort = 0): Promise<WarpOzProxyServer> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const path = url.pathname;

      // CORS preflight
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
        });
        res.end();
        return;
      }

      try {
        if (req.method === "POST" && path === "/v1/chat/completions") {
          await handleCompletions(req, res);
        } else if (req.method === "GET" && path === "/v1/models") {
          await handleModels(req, res);
        } else {
          res.writeHead(404, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: { message: "Not found" } }));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
        }
        res.end(JSON.stringify({ error: { message } }));
      }
    });

    server.listen(preferredPort, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to resolve server address"));
        return;
      }
      const port = addr.port;
      const baseUrl = `http://127.0.0.1:${port}/v1`;
      resolve({
        port,
        baseUrl,
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res());
          }),
      });
    });

    server.on("error", reject);
  });
}
