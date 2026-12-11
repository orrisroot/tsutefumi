/** Opaque client-facing model IDs: HMAC digests that never reveal the real upstream model ID. */

import { createHmac, randomBytes } from "node:crypto";

const GENERATED_ALIAS_PREFIX = "m_";
const GENERATED_ALIAS_HEX_LENGTH = 16;
const OPAQUE_MODEL_ID_RE = /^m_[0-9a-f]{16}$/;

/**
 * Cryptographically random per-process fallback secret used when `MODEL_ID_SECRET`
 * is not explicitly configured. Prevents offline dictionary attacks against local
 * providers with empty `api_key` and decouples opaque IDs from API key rotation.
 */
const PROCESS_MODEL_ID_SECRET = randomBytes(32).toString("hex");

export function resolveModelIdSecret(explicitSecret?: string): string {
  const trimmed = (explicitSecret ?? "").trim();
  return trimmed || PROCESS_MODEL_ID_SECRET;
}

export function isOpaqueModelId(value: string): boolean {
  return OPAQUE_MODEL_ID_RE.test(value);
}

export function generateOpaqueModelId(
  secret: string,
  providerId: string,
  realModelId: string,
  suffix = "",
): string {
  const digest = createHmac("sha256", secret)
    .update(`${providerId}\0${realModelId}${suffix}`, "utf-8")
    .digest("hex")
    .slice(0, GENERATED_ALIAS_HEX_LENGTH);
  return `${GENERATED_ALIAS_PREFIX}${digest}`;
}
