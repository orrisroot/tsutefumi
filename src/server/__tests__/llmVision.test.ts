import { describe, expect, it, vi } from "vitest";
import { normalizeModalities } from "../../shared/modalities.ts";
import { detectInputModalities, fetchModels } from "../services/llmClient.ts";
import { validateImageTranscribeRequest } from "../validation.ts";

describe("normalizeModalities", () => {
  it("deduplicates known modalities and falls back for empty or invalid input", () => {
    expect(normalizeModalities(["text", "image", "image"])).toEqual(["text", "image"]);
    expect(normalizeModalities(["audio", "unknown"])).toEqual(["audio"]);
    expect(normalizeModalities([])).toEqual(["text"]);
    expect(normalizeModalities("image")).toEqual(["text"]);
    expect(normalizeModalities(["nope"], ["text", "image"])).toEqual(["text", "image"]);
  });
});

describe("detectInputModalities", () => {
  it("honours explicit upstream capability fields", () => {
    expect(detectInputModalities({ supports_vision: true }, "model-a")).toEqual(["text", "image"]);
    expect(detectInputModalities({ supports_vision: false }, "llava-1.6")).toEqual(["text"]);
    expect(detectInputModalities({ capabilities: ["completion", "vision"] }, "model-a")).toEqual([
      "text",
      "image",
    ]);
    expect(detectInputModalities({ capabilities: ["completion"] }, "model-a")).toEqual(["text"]);
    expect(detectInputModalities({ capabilities: ["audio"] }, "model-a")).toEqual(["audio"]);
    expect(detectInputModalities({ capabilities: ["audio", "chat"] }, "model-a")).toEqual([
      "text",
      "audio",
    ]);
    expect(detectInputModalities({ architecture: { modality: "text+image" } }, "model-a")).toEqual([
      "text",
      "image",
    ]);
    expect(detectInputModalities({ architecture: { modality: "text" } }, "model-a")).toEqual([
      "text",
    ]);
    expect(
      detectInputModalities({ architecture: { input_modalities: ["text", "image"] } }, "model-a"),
    ).toEqual(["text", "image"]);
  });

  it("falls back to family and model-id hints, otherwise stays unknown", () => {
    expect(detectInputModalities({ details: { families: ["llama", "llava"] } }, "model-a")).toEqual(
      ["text", "image"],
    );
    expect(detectInputModalities({ details: { family: "llava" } }, "model-a")).toEqual([
      "text",
      "image",
    ]);
    expect(detectInputModalities({}, "qwen2.5-vl-7b-instruct")).toEqual(["text", "image"]);
    expect(detectInputModalities({}, "llava-llama3-8b")).toEqual(["text", "image"]);
    expect(detectInputModalities({}, "qwen2-audio")).toEqual(["text", "audio"]);
    expect(detectInputModalities({}, "whisper-large-v3")).toEqual(["audio"]);
    expect(detectInputModalities({}, "sensevoice-small")).toEqual(["audio"]);
    expect(detectInputModalities({}, "llama3.1-8b-instruct")).toBeUndefined();
    expect(detectInputModalities({}, "some-text-model")).toBeUndefined();
  });

  it("propagates inferred modalities through fetchModels", async () => {
    const fakeFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: "llava-1.6", owned_by: "local" },
              { id: "llama3.1-8b", owned_by: "local", capabilities: ["completion"] },
              { id: "plain-model", owned_by: "local" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    ) as unknown as typeof fetch;

    const models = await fetchModels({ baseUrl: "http://127.0.0.1:1234/v1" }, fakeFetch);
    expect(models).toEqual([
      { id: "llama3.1-8b", owned_by: "local", input: ["text"] },
      { id: "llava-1.6", owned_by: "local", input: ["text", "image"] },
      { id: "plain-model", owned_by: "local" },
    ]);
  });
});

describe("validateImageTranscribeRequest", () => {
  const pngDataUrl = "data:image/png;base64,aGVsbG8=";

  it("accepts a small supported image data URL with defaults", () => {
    const result = validateImageTranscribeRequest({ image_data_url: pngDataUrl });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.provider_id).toBe("");
      expect(result.data.model).toBe("");
      expect(result.data.image_data_url).toBe(pngDataUrl);
    }
  });

  it("rejects unsupported media types and malformed base64", () => {
    for (const image_data_url of [
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      "data:text/plain;base64,aGVsbG8=",
      "data:image/png;base64,not base64!!",
      "https://example.com/image.png",
      "",
    ]) {
      const result = validateImageTranscribeRequest({ image_data_url });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.image_data_url).toBeTruthy();
      }
    }
  });

  it("rejects images over the decoded-size cap", () => {
    const oversized = `data:image/jpeg;base64,${"A".repeat(11_200_000)}`;
    const result = validateImageTranscribeRequest({ image_data_url: oversized });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.image_data_url?.join(" ")).toContain("at most");
    }
  });
});
