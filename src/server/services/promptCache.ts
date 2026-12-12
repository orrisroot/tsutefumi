/**
 * Upstream prompt-cache routing keys.
 *
 * Providers with server-side prompt caches (OpenAI `prompt_cache_key`, Azure,
 * OpenRouter, …) route by prefix hash, and use the key as a stable affinity /
 * accounting handle for requests that share a reusable prefix. The key sent
 * upstream is an HMAC of server-side material (client identity + the stable
 * prompt-prefix identity of the history being served), so neither the raw
 * client history ID nor the source text ever leaves the backend.
 */

import { createHmac } from "node:crypto";

/** `tsutefumi-` plus 32 hex chars: comfortably under the common 64-char key limit. */
const PROMPT_CACHE_KEY_PREFIX = "tsutefumi-";
const PROMPT_CACHE_KEY_DIGEST_CHARS = 32;

/**
 * Derive the `prompt_cache_key` for one logical conversation/history.
 *
 * `material` must be stable for every request that shares the reusable prompt
 * prefix (for Q&A: the same source + translation; it must not include the
 * per-turn question or transcript). Returns "" when no secret is available,
 * in which case callers omit the field entirely.
 */
export function derivePromptCacheKey(secret: string, material: string): string {
  const trimmedSecret = (secret ?? "").trim();
  const trimmedMaterial = (material ?? "").trim();
  if (!trimmedSecret || !trimmedMaterial) return "";
  const digest = createHmac("sha256", trimmedSecret)
    .update(trimmedMaterial, "utf-8")
    .digest("hex")
    .slice(0, PROMPT_CACHE_KEY_DIGEST_CHARS);
  return `${PROMPT_CACHE_KEY_PREFIX}${digest}`;
}
