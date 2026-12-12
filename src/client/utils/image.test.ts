import { describe, expect, it } from "vitest";
import { computeTargetSize, isSupportedImageFile, resolveImagePasteAction } from "./image";

describe("image sizing", () => {
  it("scales down to the longest-edge cap without upscaling", () => {
    expect(computeTargetSize(4000, 3000)).toEqual({ width: 1568, height: 1176 });
    expect(computeTargetSize(800, 600)).toEqual({ width: 800, height: 600 });
    expect(computeTargetSize(100, 5000, 1000)).toEqual({ width: 20, height: 1000 });
    expect(computeTargetSize(1568, 1568)).toEqual({ width: 1568, height: 1568 });
    expect(computeTargetSize(0, 0)).toEqual({ width: 1, height: 1 });
  });
});

describe("image type detection", () => {
  it("accepts the raster types the server accepts, case-insensitively", () => {
    for (const type of ["image/jpeg", "image/png", "image/webp", "image/gif", "IMAGE/PNG"]) {
      expect(isSupportedImageFile({ type })).toBe(true);
    }
    for (const type of ["image/avif", "image/svg+xml", "text/plain", "application/pdf", ""]) {
      expect(isSupportedImageFile({ type })).toBe(false);
    }
  });
});

describe("image paste decision", () => {
  const idle = { isTranscribingImage: false, isStreaming: false };

  it("transcribes with a vision model, explains otherwise, and ignores busy panes", () => {
    expect(resolveImagePasteAction({ ...idle, supportsVision: true })).toBe("transcribe");
    expect(resolveImagePasteAction({ ...idle, supportsVision: false })).toBe("unsupported");
    expect(
      resolveImagePasteAction({
        supportsVision: true,
        isTranscribingImage: true,
        isStreaming: false,
      }),
    ).toBe("ignore");
    expect(
      resolveImagePasteAction({
        supportsVision: false,
        isTranscribingImage: false,
        isStreaming: true,
      }),
    ).toBe("ignore");
  });
});
