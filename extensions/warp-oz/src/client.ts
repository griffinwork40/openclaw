/**
 * Warp Oz SDK client wrapper.
 *
 * Provides two modes of interaction with the Warp platform:
 * 1. REST API via oz-agent-sdk (for cloud agent orchestration)
 * 2. CLI subprocess via `oz agent run --output-format json` (for streaming NDJSON)
 */

import { OzAPI } from "oz-agent-sdk";

export type WarpOzClientOptions = {
  /** Warp API key (wk-...). Falls back to WARP_API_KEY env var. */
  apiKey?: string;
};

let cachedClient: OzAPI | null = null;
let cachedApiKey: string | null = null;

/**
 * Returns a singleton OzAPI instance, re-creating it only when the key changes.
 */
export function getOzClient(options: WarpOzClientOptions = {}): OzAPI {
  const apiKey = options.apiKey ?? process.env.WARP_API_KEY;
  if (!apiKey) {
    throw new Error(
      "WARP_API_KEY is not set. Generate one at Warp → Settings → Platform → API Keys.",
    );
  }
  if (cachedClient && cachedApiKey === apiKey) {
    return cachedClient;
  }
  cachedClient = new OzAPI({ apiKey });
  cachedApiKey = apiKey;
  return cachedClient;
}

/**
 * Resolve the `oz` CLI binary path. Prefers WARP_OZ_PATH env override,
 * then falls back to `oz` on PATH.
 */
export function resolveOzBin(): string {
  return process.env.WARP_OZ_PATH ?? "oz";
}
