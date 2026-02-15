/**
 * Parser for the NDJSON event stream produced by `oz agent run --output-format json`.
 *
 * Event types observed:
 *   {"type":"system","event_type":"conversation_started","conversation_id":"..."}
 *   {"type":"agent","text":"..."}
 *   {"type":"tool_call","tool":"run_command","command":"..."}
 *   {"type":"tool_result","tool":"run_command","status":"complete","exit_code":0,"output":"..."}
 */

// ---------------------------------------------------------------------------
// Event types
// ---------------------------------------------------------------------------

export type OzSystemEvent = {
  type: "system";
  event_type: string;
  conversation_id?: string;
};

export type OzAgentEvent = {
  type: "agent";
  text: string;
};

export type OzToolCallEvent = {
  type: "tool_call";
  tool: string;
  [key: string]: unknown;
};

export type OzToolResultEvent = {
  type: "tool_result";
  tool: string;
  status: string;
  exit_code?: number;
  output?: string;
  [key: string]: unknown;
};

export type OzEvent = OzSystemEvent | OzAgentEvent | OzToolCallEvent | OzToolResultEvent;

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/**
 * Parse a single NDJSON line into a typed event. Returns `null` for blank
 * lines or unparseable input.
 */
export function parseOzEvent(line: string): OzEvent | null {
  const trimmed = line.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (typeof parsed !== "object" || parsed === null || typeof parsed.type !== "string") {
      return null;
    }
    return parsed as unknown as OzEvent;
  } catch {
    return null;
  }
}

/**
 * Parse a complete NDJSON blob (multiple lines) into an array of events.
 */
export function parseOzEvents(ndjson: string): OzEvent[] {
  return ndjson
    .split("\n")
    .map(parseOzEvent)
    .filter((event): event is OzEvent => event !== null);
}

// ---------------------------------------------------------------------------
// Streaming line parser
// ---------------------------------------------------------------------------

/**
 * Incremental line parser for streaming NDJSON from a child process.
 * Feed raw chunks via `push()`, receive parsed events via the callback.
 */
export function createOzLineParser(onEvent: (event: OzEvent) => void): {
  push: (chunk: string) => void;
  flush: () => void;
} {
  let buffer = "";
  return {
    push(chunk: string) {
      buffer += chunk;
      const lines = buffer.split("\n");
      // Keep the last (possibly incomplete) segment in the buffer
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const event = parseOzEvent(line);
        if (event) {
          onEvent(event);
        }
      }
    },
    flush() {
      if (buffer.trim()) {
        const event = parseOzEvent(buffer);
        if (event) {
          onEvent(event);
        }
      }
      buffer = "";
    },
  };
}

// ---------------------------------------------------------------------------
// Aggregation helpers
// ---------------------------------------------------------------------------

export type OzRunResult = {
  /** Concatenated agent text output */
  text: string;
  /** Conversation ID from the system event (for continuity) */
  conversationId?: string;
  /** All events in order */
  events: OzEvent[];
  /** Tool calls made by the agent */
  toolCalls: OzToolCallEvent[];
  /** Tool results received */
  toolResults: OzToolResultEvent[];
};

/**
 * Aggregate parsed events into a structured result.
 */
export function aggregateOzEvents(events: OzEvent[]): OzRunResult {
  let text = "";
  let conversationId: string | undefined;
  const toolCalls: OzToolCallEvent[] = [];
  const toolResults: OzToolResultEvent[] = [];

  for (const event of events) {
    switch (event.type) {
      case "system":
        if (event.conversation_id) {
          conversationId = event.conversation_id;
        }
        break;
      case "agent":
        text += event.text;
        break;
      case "tool_call":
        toolCalls.push(event);
        break;
      case "tool_result":
        toolResults.push(event);
        break;
    }
  }

  return { text, conversationId, events, toolCalls, toolResults };
}
