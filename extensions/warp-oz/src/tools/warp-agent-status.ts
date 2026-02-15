/**
 * Tool: warp_agent_status
 *
 * Retrieves the status and details of a Warp cloud agent run.
 */

import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import { Type } from "@sinclair/typebox";
import { getOzClient } from "../client.js";

const parameters = Type.Object({
  run_id: Type.String({ description: "The run ID returned by warp_agent_run" }),
});

type Params = { run_id: string };

export function createWarpAgentStatusTool(apiKey?: string): AgentTool<Params, unknown> {
  return {
    name: "warp_agent_status",
    description:
      "Check the status of a Warp cloud agent run. Returns state, artifacts (plans, PRs), " +
      "session link, and usage information.",
    parameters,
    async execute(_callId: string, params: Params): Promise<AgentToolResult<unknown>> {
      const client = getOzClient({ apiKey });
      const run = await client.agent.runs.retrieve(params.run_id);

      const result = {
        run_id: run.run_id,
        state: run.state,
        title: run.title,
        prompt: run.prompt,
        created_at: run.created_at,
        updated_at: run.updated_at,
        session_link: run.session_link,
        artifacts: run.artifacts?.map((a) => ({
          type: a.artifact_type,
          ...(a.artifact_type === "PULL_REQUEST" ? { url: a.data.url, branch: a.data.branch } : {}),
          ...(a.artifact_type === "PLAN" ? { title: (a.data as { title?: string }).title } : {}),
        })),
        status_message: run.status_message?.message,
        request_usage: run.request_usage,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        details: result,
      };
    },
  };
}
