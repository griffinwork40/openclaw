/**
 * Tool: warp_agent_list
 *
 * Lists recent Warp cloud agent runs with optional filtering.
 */

import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";
import { Type } from "@sinclair/typebox";
import { getOzClient } from "../client.js";

const parameters = Type.Object({
  state: Type.Optional(
    Type.String({
      description:
        "Filter by run state: QUEUED, PENDING, CLAIMED, INPROGRESS, SUCCEEDED, FAILED, CANCELLED",
    }),
  ),
  limit: Type.Optional(
    Type.Number({ description: "Maximum number of runs to return (default: 10)" }),
  ),
  model_id: Type.Optional(Type.String({ description: "Filter by model ID" })),
});

type Params = {
  state?: string;
  limit?: number;
  model_id?: string;
};

const VALID_STATES = new Set([
  "QUEUED",
  "PENDING",
  "CLAIMED",
  "INPROGRESS",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
]);

type RunState =
  | "QUEUED"
  | "PENDING"
  | "CLAIMED"
  | "INPROGRESS"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED";

export function createWarpAgentListTool(apiKey?: string): AgentTool<Params, unknown> {
  return {
    name: "warp_agent_list",
    description: "List recent Warp cloud agent runs. Optionally filter by state or model.",
    parameters,
    async execute(_callId: string, params: Params): Promise<AgentToolResult<unknown>> {
      const client = getOzClient({ apiKey });

      const stateFilter: RunState[] | undefined =
        params.state && VALID_STATES.has(params.state.toUpperCase())
          ? [params.state.toUpperCase() as RunState]
          : undefined;

      const response = await client.agent.runs.list({
        limit: params.limit ?? 10,
        state: stateFilter,
        model_id: params.model_id,
      });

      const runs = response.runs.map((run) => ({
        run_id: run.run_id,
        state: run.state,
        title: run.title,
        created_at: run.created_at,
        session_link: run.session_link,
      }));

      const result = {
        count: runs.length,
        has_more: response.page_info.has_next_page,
        runs,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        details: result,
      };
    },
  };
}
