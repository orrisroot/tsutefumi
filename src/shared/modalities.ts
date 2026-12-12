import {
  DEFAULT_INPUT_MODALITIES,
  DEFAULT_OUTPUT_MODALITIES,
  MODEL_MODALITIES,
} from "./constants.ts";
import type { ModelInfo, ModelModality } from "./types.ts";

const VALID_MODALITIES: ReadonlySet<string> = new Set(MODEL_MODALITIES);

export function isModelModality(value: unknown): value is ModelModality {
  return typeof value === "string" && VALID_MODALITIES.has(value);
}

/** Deduplicate and validate configured modalities; empty or invalid input falls back. */
export function normalizeModalities(
  raw: unknown,
  fallback: readonly ModelModality[] = DEFAULT_INPUT_MODALITIES,
): ModelModality[] {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set<ModelModality>();
  for (const value of raw) {
    if (isModelModality(value)) seen.add(value);
  }
  return seen.size > 0 ? [...seen] : [...fallback];
}

/** The model's effective input modalities (public API defaults to text). */
export function modelInputModalities(model: Pick<ModelInfo, "input">): ModelModality[] {
  return model.input ?? [...DEFAULT_INPUT_MODALITIES];
}

/** The model's effective output modalities (public API defaults to text). */
export function modelOutputModalities(model: Pick<ModelInfo, "output">): ModelModality[] {
  return model.output ?? [...DEFAULT_OUTPUT_MODALITIES];
}

/** Whether the model accepts image input (drives image transcription in the UI). */
export function supportsImageInput(model: Pick<ModelInfo, "input">): boolean {
  return modelInputModalities(model).includes("image");
}
