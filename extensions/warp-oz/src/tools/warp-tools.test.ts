import { describe, expect, it, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mocks — must be declared before imports that use them
// ---------------------------------------------------------------------------

const mockRun = vi.fn();
const mockRetrieve = vi.fn();
const mockList = vi.fn();

const mockClient = {
  agent: {
    run: mockRun,
    runs: {
      retrieve: mockRetrieve,
      list: mockList,
    },
  },
};

vi.mock("../client.js", () => ({
  getOzClient: () => mockClient,
  resolveOzBin: () => "oz",
}));

vi.mock("node:child_process", () => ({
  execFile: vi.fn(),
}));

import { execFile } from "node:child_process";
import { createWarpAgentListTool } from "./warp-agent-list.js";
import { createWarpAgentRunTool } from "./warp-agent-run.js";
import { createWarpAgentStatusTool } from "./warp-agent-status.js";
import { createWarpAskTool, runOzAgent } from "./warp-ask.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// warp_agent_run
// ---------------------------------------------------------------------------

describe("warp_agent_run tool", () => {
  it("creates a tool with correct name and schema", () => {
    const tool = createWarpAgentRunTool("wk-test");
    expect(tool.name).toBe("warp_agent_run");
    expect(tool.parameters).toBeDefined();
  });

  it("calls SDK agent.run with correct params", async () => {
    mockRun.mockResolvedValueOnce({
      run_id: "run-123",
      state: "QUEUED",
      task_id: "task-123",
    });

    const tool = createWarpAgentRunTool("wk-test");
    const result = await tool.execute("call-1", {
      prompt: "Fix the bug",
      model: "claude-4-5-sonnet",
      environment_id: "env-1",
    });

    expect(mockRun).toHaveBeenCalledWith({
      prompt: "Fix the bug",
      conversation_id: undefined,
      title: undefined,
      skill: undefined,
      config: {
        model_id: "claude-4-5-sonnet",
        environment_id: "env-1",
      },
    });

    expect(result.details).toMatchObject({
      run_id: "run-123",
      state: "QUEUED",
    });
  });
});

// ---------------------------------------------------------------------------
// warp_agent_status
// ---------------------------------------------------------------------------

describe("warp_agent_status tool", () => {
  it("creates a tool with correct name", () => {
    const tool = createWarpAgentStatusTool("wk-test");
    expect(tool.name).toBe("warp_agent_status");
  });

  it("calls SDK runs.retrieve and returns details", async () => {
    mockRetrieve.mockResolvedValueOnce({
      run_id: "run-123",
      state: "SUCCEEDED",
      title: "Fix auth bug",
      prompt: "Fix the auth bug",
      created_at: "2026-02-14T00:00:00Z",
      updated_at: "2026-02-14T00:05:00Z",
      session_link: "https://app.warp.dev/session/abc",
      artifacts: [
        {
          artifact_type: "PULL_REQUEST",
          created_at: "2026-02-14T00:04:00Z",
          data: { url: "https://github.com/org/repo/pull/42", branch: "fix-auth" },
        },
      ],
      status_message: { message: "Completed" },
      request_usage: { inference_cost: 0.05, compute_cost: 0.01 },
    });

    const tool = createWarpAgentStatusTool("wk-test");
    const result = await tool.execute("call-2", { run_id: "run-123" });

    expect(mockRetrieve).toHaveBeenCalledWith("run-123");
    // oxlint-disable-next-line typescript/no-explicit-any
    const details = result.details as any;
    expect(details.state).toBe("SUCCEEDED");
    expect(details.artifacts).toHaveLength(1);
    expect(details.artifacts[0].type).toBe("PULL_REQUEST");
    expect(details.artifacts[0].url).toBe("https://github.com/org/repo/pull/42");
  });
});

// ---------------------------------------------------------------------------
// warp_agent_list
// ---------------------------------------------------------------------------

describe("warp_agent_list tool", () => {
  it("creates a tool with correct name", () => {
    const tool = createWarpAgentListTool("wk-test");
    expect(tool.name).toBe("warp_agent_list");
  });

  it("calls SDK runs.list with filters", async () => {
    mockList.mockResolvedValueOnce({
      runs: [
        {
          run_id: "run-1",
          state: "SUCCEEDED",
          title: "Task 1",
          created_at: "2026-02-14T00:00:00Z",
          session_link: "https://app.warp.dev/session/1",
        },
        {
          run_id: "run-2",
          state: "INPROGRESS",
          title: "Task 2",
          created_at: "2026-02-14T01:00:00Z",
          session_link: null,
        },
      ],
      page_info: { has_next_page: false },
    });

    const tool = createWarpAgentListTool("wk-test");
    const result = await tool.execute("call-3", { limit: 5 });

    expect(mockList).toHaveBeenCalledWith({
      limit: 5,
      state: undefined,
      model_id: undefined,
    });
    // oxlint-disable-next-line typescript/no-explicit-any
    const details = result.details as any;
    expect(details.count).toBe(2);
    expect(details.has_more).toBe(false);
  });

  it("filters by state (case-insensitive)", async () => {
    mockList.mockResolvedValueOnce({
      runs: [],
      page_info: { has_next_page: false },
    });

    const tool = createWarpAgentListTool("wk-test");
    await tool.execute("call-4", { state: "succeeded" });

    expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ state: ["SUCCEEDED"] }));
  });
});

// ---------------------------------------------------------------------------
// warp_ask (CLI wrapper)
// ---------------------------------------------------------------------------

describe("warp_ask tool", () => {
  it("creates a tool with correct name", () => {
    const tool = createWarpAskTool();
    expect(tool.name).toBe("warp_ask");
  });

  it("parses NDJSON output from oz CLI", async () => {
    const ndjsonOutput = [
      '{"type":"system","event_type":"conversation_started","conversation_id":"conv-99"}',
      '{"type":"agent","text":"2 + 2 = 4\\n"}',
    ].join("\n");

    // oxlint-disable-next-line typescript/no-explicit-any
    (execFile as any).mockImplementation(
      (
        _bin: string,
        _args: string[],
        _opts: unknown,
        cb: (err: null, stdout: string, stderr: string) => void,
      ) => {
        cb(null, ndjsonOutput, "");
      },
    );

    const tool = createWarpAskTool();
    const result = await tool.execute("call-5", { prompt: "What is 2+2?" });

    expect(result.content[0]).toMatchObject({ type: "text", text: "2 + 2 = 4" });
    // oxlint-disable-next-line typescript/no-explicit-any
    const details = result.details as any;
    expect(details.conversation_id).toBe("conv-99");
    expect(details.tool_calls_count).toBe(0);
  });

  it("includes tool calls metadata when agent uses tools", async () => {
    const ndjsonOutput = [
      '{"type":"system","event_type":"conversation_started","conversation_id":"conv-100"}',
      '{"type":"agent","text":"Let me check.\\n"}',
      '{"type":"tool_call","tool":"run_command","command":"ls /tmp"}',
      '{"type":"tool_result","tool":"run_command","status":"complete","exit_code":0,"output":"files"}',
      '{"type":"agent","text":"Found files.\\n"}',
    ].join("\n");

    // oxlint-disable-next-line typescript/no-explicit-any
    (execFile as any).mockImplementation(
      (
        _bin: string,
        _args: string[],
        _opts: unknown,
        cb: (err: null, stdout: string, stderr: string) => void,
      ) => {
        cb(null, ndjsonOutput, "");
      },
    );

    const tool = createWarpAskTool();
    const result = await tool.execute("call-6", {
      prompt: "List files",
      model: "claude-4-5-sonnet",
    });

    // oxlint-disable-next-line typescript/no-explicit-any
    const details = result.details as any;
    expect(details.tool_calls_count).toBe(1);
    expect(details.tool_calls[0].tool).toBe("run_command");
    expect(details.tool_calls[0].command).toBe("ls /tmp");
  });

  it("passes model and conversation_id to oz CLI args", async () => {
    // oxlint-disable-next-line typescript/no-explicit-any
    (execFile as any).mockImplementation(
      (
        _bin: string,
        args: string[],
        _opts: unknown,
        cb: (err: null, stdout: string, stderr: string) => void,
      ) => {
        expect(args).toContain("--model");
        expect(args).toContain("gpt-5-3-codex");
        expect(args).toContain("--conversation");
        expect(args).toContain("conv-prev");
        cb(null, '{"type":"agent","text":"ok"}', "");
      },
    );

    const tool = createWarpAskTool();
    await tool.execute("call-7", {
      prompt: "Continue",
      model: "gpt-5-3-codex",
      conversation_id: "conv-prev",
    });
  });

  it("returns (no output) when agent produces no text", async () => {
    // oxlint-disable-next-line typescript/no-explicit-any
    (execFile as any).mockImplementation(
      (
        _bin: string,
        _args: string[],
        _opts: unknown,
        cb: (err: null, stdout: string, stderr: string) => void,
      ) => {
        cb(null, '{"type":"system","event_type":"conversation_started"}', "");
      },
    );

    const tool = createWarpAskTool();
    const result = await tool.execute("call-8", { prompt: "empty" });
    expect(result.content[0]).toMatchObject({ type: "text", text: "(no output)" });
  });
});

// ---------------------------------------------------------------------------
// runOzAgent (unit)
// ---------------------------------------------------------------------------

describe("runOzAgent", () => {
  it("builds correct args for basic prompt", async () => {
    // oxlint-disable-next-line typescript/no-explicit-any
    (execFile as any).mockImplementation(
      (
        bin: string,
        args: string[],
        _opts: unknown,
        cb: (err: null, stdout: string, stderr: string) => void,
      ) => {
        expect(bin).toBe("oz");
        expect(args).toEqual(["agent", "run", "--prompt", "hello", "--output-format", "json"]);
        cb(null, '{"type":"agent","text":"hi"}', "");
      },
    );

    const result = await runOzAgent({ prompt: "hello" });
    expect(result.stdout).toContain("hi");
  });

  it("uses custom ozBin when provided", async () => {
    // oxlint-disable-next-line typescript/no-explicit-any
    (execFile as any).mockImplementation(
      (
        bin: string,
        _args: string[],
        _opts: unknown,
        cb: (err: null, stdout: string, stderr: string) => void,
      ) => {
        expect(bin).toBe("/custom/oz");
        cb(null, "", "");
      },
    );

    await runOzAgent({ prompt: "test", ozBin: "/custom/oz" });
  });
});
