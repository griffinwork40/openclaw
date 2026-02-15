/**
 * Tool: warp_agent_run
 *
 * Spawns a Warp cloud agent run via the oz-agent-sdk REST API.
 * Returns the run ID, initial state, and session link for monitoring.
 */

import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import { Type } from "@sinclair/typebox";
import { getOzClient } from "../client.js";

const parameters = Type.Object({
  prompt: Type.String({ description: "The prompt/instruction for the agent to execute" }),
  model: Type.Optional(
    Type.String({
      description: "LLM model ID (e.g. claude-4-5-sonnet). Uses team default if omitted",
    }),
  ),
  environment_id: Type.Optional(Type.String({ description: "Cloud environment ID to run in" })),
  skill: Type.Optional(Type.String({ description: "Skill spec (e.g. org/repo:skill_name)" })),
  title: Type.Optional(Type.String({ description: "Custom title for the run" })),
  conversation_id: Type.Optional(
    Type.String({ description: "Continue an existing conversation by ID" }),
  ),
});

type Params = {
  prompt: string;
  model?: string;
  environment_id?: string;
  skill?: string;
  title?: string;
  conversation_id?: string;
};

export function createWarpAgentRunTool(apiKey?: string): AgentTool<Params, unknown> {
  return {
    name: "warp_agent_run",
    description:
      "Spawn a Warp cloud agent to execute a task. The agent runs in a sandboxed cloud " +
      "environment with access to shell, file editing, code search, MCP tools, and more. " +
      "Returns a run ID that can be used with warp_agent_status to check progress.",
    parameters,
    async execute(_callId: string, params: Params): Promise<AgentToolResult<unknown>> {
      const client = getOzClient({ apiKey });
      const response = await client.agent.run({
        prompt: params.prompt,
        conversation_id: params.conversation_id,
        title: params.title,
        skill: params.skill,
        config: {
          model_id: params.model,
          environment_id: params.environment_id,
        },
      });

      const result = {
        run_id: response.run_id,
        state: response.state,
        message: `Cloud agent run created (${response.state}). Use warp_agent_status with run_id to check progress.`,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        details: result,
      };
    },
  };
}
