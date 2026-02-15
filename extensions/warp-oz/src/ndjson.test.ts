import { describe, expect, it } from "vitest";
import {
  aggregateOzEvents,
  parseOzEvent,
  parseOzEvents,
  type OzAgentEvent,
  type OzSystemEvent,
  type OzToolCallEvent,
  type OzToolResultEvent,
} from "./ndjson.js";

describe("parseOzEvent", () => {
  it("parses a system event", () => {
    const event = parseOzEvent(
      '{"type":"system","event_type":"conversation_started","conversation_id":"abc-123"}',
    );
    expect(event).toEqual({
      type: "system",
      event_type: "conversation_started",
      conversation_id: "abc-123",
    });
  });

  it("parses an agent event", () => {
    const event = parseOzEvent('{"type":"agent","text":"Hello world\\n"}');
    expect(event).toEqual({ type: "agent", text: "Hello world\n" });
  });

  it("parses a tool_call event", () => {
    const event = parseOzEvent('{"type":"tool_call","tool":"run_command","command":"ls -la"}');
    expect(event).toEqual({
      type: "tool_call",
      tool: "run_command",
      command: "ls -la",
    });
  });

  it("parses a tool_result event", () => {
    const event = parseOzEvent(
      '{"type":"tool_result","tool":"run_command","status":"complete","exit_code":0,"output":"file.txt"}',
    );
    expect(event).toEqual({
      type: "tool_result",
      tool: "run_command",
      status: "complete",
      exit_code: 0,
      output: "file.txt",
    });
  });

  it("returns null for empty lines", () => {
    expect(parseOzEvent("")).toBeNull();
    expect(parseOzEvent("   ")).toBeNull();
    expect(parseOzEvent("\n")).toBeNull();
  });

  it("returns null for invalid JSON", () => {
    expect(parseOzEvent("not json")).toBeNull();
    expect(parseOzEvent("{invalid}")).toBeNull();
  });

  it("returns null for JSON without type field", () => {
    expect(parseOzEvent('{"foo":"bar"}')).toBeNull();
  });

  it("returns null for non-object JSON", () => {
    expect(parseOzEvent('"just a string"')).toBeNull();
    expect(parseOzEvent("42")).toBeNull();
    expect(parseOzEvent("null")).toBeNull();
  });

  it("handles leading/trailing whitespace", () => {
    const event = parseOzEvent('  {"type":"agent","text":"hi"}  ');
    expect(event).toEqual({ type: "agent", text: "hi" });
  });
});

describe("parseOzEvents", () => {
  it("parses multi-line NDJSON", () => {
    const ndjson = [
      '{"type":"system","event_type":"conversation_started","conversation_id":"conv-1"}',
      '{"type":"agent","text":"I will help.\\n"}',
      '{"type":"tool_call","tool":"run_command","command":"echo hi"}',
      '{"type":"tool_result","tool":"run_command","status":"complete","exit_code":0,"output":"hi"}',
      '{"type":"agent","text":"Done.\\n"}',
    ].join("\n");

    const events = parseOzEvents(ndjson);
    expect(events).toHaveLength(5);
    expect(events[0]!.type).toBe("system");
    expect(events[1]!.type).toBe("agent");
    expect(events[2]!.type).toBe("tool_call");
    expect(events[3]!.type).toBe("tool_result");
    expect(events[4]!.type).toBe("agent");
  });

  it("skips blank lines and invalid entries", () => {
    const ndjson = [
      '{"type":"agent","text":"hello"}',
      "",
      "garbage",
      '{"type":"agent","text":" world"}',
    ].join("\n");

    const events = parseOzEvents(ndjson);
    expect(events).toHaveLength(2);
    expect((events[0] as OzAgentEvent).text).toBe("hello");
    expect((events[1] as OzAgentEvent).text).toBe(" world");
  });

  it("handles empty input", () => {
    expect(parseOzEvents("")).toEqual([]);
  });
});

describe("aggregateOzEvents", () => {
  it("concatenates agent text", () => {
    const events = parseOzEvents(
      ['{"type":"agent","text":"Hello "}', '{"type":"agent","text":"world!"}'].join("\n"),
    );
    const result = aggregateOzEvents(events);
    expect(result.text).toBe("Hello world!");
  });

  it("extracts conversation ID from system event", () => {
    const events = parseOzEvents(
      '{"type":"system","event_type":"conversation_started","conversation_id":"conv-42"}',
    );
    const result = aggregateOzEvents(events);
    expect(result.conversationId).toBe("conv-42");
  });

  it("collects tool calls and results", () => {
    const events = parseOzEvents(
      [
        '{"type":"tool_call","tool":"run_command","command":"ls"}',
        '{"type":"tool_result","tool":"run_command","status":"complete","exit_code":0,"output":"a.txt"}',
        '{"type":"tool_call","tool":"read_files","paths":["/tmp/foo"]}',
        '{"type":"tool_result","tool":"read_files","status":"complete"}',
      ].join("\n"),
    );
    const result = aggregateOzEvents(events);
    expect(result.toolCalls).toHaveLength(2);
    expect(result.toolResults).toHaveLength(2);
    expect(result.toolCalls[0]!.tool).toBe("run_command");
    expect(result.toolCalls[1]!.tool).toBe("read_files");
  });

  it("handles full realistic session", () => {
    const ndjson = [
      '{"type":"system","event_type":"conversation_started","conversation_id":"real-conv"}',
      '{"type":"agent","text":"I\'ll list the files.\\n"}',
      '{"type":"tool_call","tool":"run_command","command":"ls -lah /tmp/oz-*"}',
      '{"type":"tool_result","tool":"run_command","status":"complete","exit_code":0,"output":"file1\\nfile2"}',
      '{"type":"agent","text":"Here are the files:\\n- file1\\n- file2\\n"}',
    ].join("\n");

    const result = aggregateOzEvents(parseOzEvents(ndjson));
    expect(result.conversationId).toBe("real-conv");
    expect(result.text).toBe("I'll list the files.\nHere are the files:\n- file1\n- file2\n");
    expect(result.toolCalls).toHaveLength(1);
    expect(result.toolResults).toHaveLength(1);
    expect(result.events).toHaveLength(5);
  });

  it("handles empty events array", () => {
    const result = aggregateOzEvents([]);
    expect(result.text).toBe("");
    expect(result.conversationId).toBeUndefined();
    expect(result.toolCalls).toEqual([]);
    expect(result.toolResults).toEqual([]);
  });
});
