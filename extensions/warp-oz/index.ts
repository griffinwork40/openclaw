/**
 * Warp Oz plugin for OpenClaw.
 *
 * Registers cloud agent tools (warp_agent_run, warp_agent_status, warp_agent_list),
 * a CLI-based warp_ask tool, and an OpenAI-compatible local proxy that lets
 * warp-oz act as a native model provider in OpenClaw's ModelProviderConfig system.
 */

import type {
  AnyAgentTool,
  OpenClawPluginApi,
  OpenClawPluginToolFactory,
  ProviderAuthContext,
  ProviderAuthResult,
} from "../../src/plugins/types.js";
import { startWarpOzProxy, type WarpOzProxyServer } from "./src/proxy.js";
import { createWarpAgentListTool } from "./src/tools/warp-agent-list.js";
import { createWarpAgentRunTool } from "./src/tools/warp-agent-run.js";
import { createWarpAgentStatusTool } from "./src/tools/warp-agent-status.js";
import { createWarpAskTool } from "./src/tools/warp-ask.js";

/** Default models exposed through the warp-oz provider. */
const DEFAULT_MODEL_IDS = [
  "claude-4-6-opus-max",
  "claude-4-5-sonnet",
  "gpt-5-3-codex",
  "gemini-3-pro",
  "auto-genius",
] as const;

/** Default proxy port. 0 = auto-assign. */
const DEFAULT_PROXY_PORT = 0;

/** Singleton proxy server handle. */
let proxyServer: WarpOzProxyServer | null = null;

/**
 * Ensure the local OpenAI-compatible proxy is running. Starts it on first call
 * and reuses the instance on subsequent calls.
 */
async function ensureProxy(port: number): Promise<WarpOzProxyServer> {
  if (proxyServer) {
    return proxyServer;
  }
  proxyServer = await startWarpOzProxy(port);
  return proxyServer;
}

export default function register(api: OpenClawPluginApi) {
  const apiKey = resolveApiKey(api);
  const pluginCfg = (api.pluginConfig ?? {}) as Record<string, unknown>;
  const proxyPort =
    typeof pluginCfg.proxyPort === "number" ? pluginCfg.proxyPort : DEFAULT_PROXY_PORT;

  // -- Cloud Agent Tools (optional; need WARP_API_KEY) ----------------------
  api.registerTool(
    ((ctx) => {
      if (ctx.sandboxed) {
        return null;
      }
      const key = apiKey ?? process.env.WARP_API_KEY;
      if (!key) {
        return null;
      }
      return [
        createWarpAgentRunTool(key),
        createWarpAgentStatusTool(key),
        createWarpAgentListTool(key),
      ] as AnyAgentTool[];
    }) as OpenClawPluginToolFactory,
    { optional: true },
  );

  // -- warp_ask (CLI wrapper, needs `oz` on PATH) ---------------------------
  api.registerTool(
    ((ctx) => {
      if (ctx.sandboxed) {
        return null;
      }
      return createWarpAskTool() as AnyAgentTool;
    }) as OpenClawPluginToolFactory,
    { optional: true },
  );

  // -- Provider: warp-oz (local proxy + optional API key) -------------------
  api.registerProvider({
    id: "warp-oz",
    label: "Warp Oz",
    docsPath: "/providers/models",
    aliases: ["warp"],
    auth: [
      {
        id: "cli-proxy",
        label: "CLI Proxy (oz login)",
        hint: "Uses `oz` CLI auth (run `oz login` first). No API key needed — a local proxy translates requests to oz agent run.",
        kind: "api_key",
        run: async (_ctx: ProviderAuthContext): Promise<ProviderAuthResult> => {
          // Start the proxy to discover its port
          const proxy = await ensureProxy(proxyPort);
          return buildProviderResult(proxy.baseUrl, "warp-oz-proxy-local");
        },
      },
      {
        id: "api-key",
        label: "API Key",
        hint: "Paste your WARP_API_KEY (starts with wk-). Generate at Warp → Settings → Platform → API Keys.",
        kind: "api_key",
        run: async (ctx: ProviderAuthContext): Promise<ProviderAuthResult> => {
          const keyInput = await ctx.prompter.text({
            message: "WARP_API_KEY (wk-...)",
            validate: (value: string) => {
              const trimmed = value.trim();
              if (!trimmed) {
                return "API key is required";
              }
              if (!trimmed.startsWith("wk-")) {
                return "Warp API keys start with wk-";
              }
              return undefined;
            },
          });

          const key = String(keyInput).trim();

          // Start the proxy — the API key is used for cloud tools, not the proxy
          const proxy = await ensureProxy(proxyPort);
          const result = buildProviderResult(proxy.baseUrl, key);

          // Also store the API key credential for cloud agent tools
          result.profiles.push({
            profileId: "warp-oz:api-key",
            credential: {
              type: "token",
              provider: "warp-oz",
              token: key,
            },
          });

          return result;
        },
      },
    ],
  });

  // Eagerly start the proxy if oz is on PATH (non-blocking, best-effort)
  ensureProxy(proxyPort).catch(() => {
    // oz not available or port busy — proxy will start on first auth
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function buildProviderResult(baseUrl: string, apiKeyValue: string): ProviderAuthResult {
  return {
    profiles: [
      {
        profileId: "warp-oz:cli-proxy",
        credential: {
          type: "token",
          provider: "warp-oz",
          token: apiKeyValue,
        },
      },
    ],
    configPatch: {
      models: {
        providers: {
          "warp-oz": {
            baseUrl,
            apiKey: apiKeyValue,
            api: "openai-completions" as const,
            models: DEFAULT_MODEL_IDS.map((id) => ({
              id,
              name: id,
              api: "openai-completions" as const,
              reasoning: false,
              input: ["text"] as Array<"text" | "image">,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 200_000,
              maxTokens: 16_384,
            })),
          },
        },
      },
      agents: {
        defaults: {
          models: Object.fromEntries(DEFAULT_MODEL_IDS.map((id) => [`warp-oz/${id}`, {}])),
        },
      },
    },
    defaultModel: `warp-oz/${DEFAULT_MODEL_IDS[0]}`,
    notes: [
      `Warp Oz proxy running at ${baseUrl}`,
      "Models route through a local proxy → oz CLI → Warp platform.",
      "Run \`oz login\` to authenticate, or set WARP_API_KEY for cloud agent tools.",
      "Cloud agent runs consume Warp credits. Check usage at oz.warp.dev.",
    ],
  };
}

/**
 * Resolve API key from plugin config or environment.
 */
function resolveApiKey(api: OpenClawPluginApi): string | undefined {
  const fromConfig = api.pluginConfig as Record<string, unknown> | undefined;
  if (typeof fromConfig?.apiKey === "string" && fromConfig.apiKey) {
    return fromConfig.apiKey;
  }
  return process.env.WARP_API_KEY;
}
