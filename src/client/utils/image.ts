import { MAX_IMAGE_BYTES } from "../../shared/constants.ts";

/** Original screenshot/photo size accepted before downscaling. */
export const MAX_IMAGE_INPUT_BYTES = 10 * 1024 * 1024;
/** Longest edge (px) of the resized image sent to the vision model. */
export const MAX_IMAGE_DIMENSION_PX = 1568;

/** Raster types the server accepts for image transcription. */
export const SUPPORTED_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

export type ImageProcessingErrorCode = "unsupported_type" | "too_large" | "decode_failed";

export class ImageProcessingError extends Error {
  readonly code: ImageProcessingErrorCode;
  constructor(code: ImageProcessingErrorCode, message: string) {
    super(message);
    this.name = "ImageProcessingError";
    this.code = code;
  }
}

/** Whether `file` looks like a still image the browser can rasterize (paste/drop entry point). */
export function isSupportedImageFile(file: { type: string }): boolean {
  return SUPPORTED_IMAGE_MIME_TYPES.has(file.type.toLowerCase());
}

/** What a pasted image should do: start transcription, explain why not, or leave the paste alone. */
export type ImagePasteAction = "transcribe" | "unsupported" | "ignore";

/**
 * Decide how the source pane handles an image paste: transcribe it with a
 * vision-capable model, report that the model does not accept images, or ignore
 * the paste while a stream is running.
 */
export function resolveImagePasteAction(params: {
  supportsVision: boolean;
  isTranscribingImage: boolean;
  isStreaming: boolean;
}): ImagePasteAction {
  if (params.isTranscribingImage || params.isStreaming) return "ignore";
  return params.supportsVision ? "transcribe" : "unsupported";
}

/** Scale down to fit `maxDimension` on the longest edge; never upscale. */
export function computeTargetSize(
  width: number,
  height: number,
  maxDimension = MAX_IMAGE_DIMENSION_PX,
): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.floor(width) || 1);
  const safeHeight = Math.max(1, Math.floor(height) || 1);
  const scale = Math.min(1, maxDimension / Math.max(safeWidth, safeHeight));
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/jpeg", quality);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read the resized image."));
    reader.readAsDataURL(blob);
  });
}

async function loadImageSource(file: File): Promise<{
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall through to the <img> path (e.g. formats createImageBitmap rejects).
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Image load failed."));
      img.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export interface ResizedImage {
  dataUrl: string;
  /** Object URL of the resized JPEG, for the source-pane thumbnail. Revoke when done. */
  previewUrl: string;
  width: number;
  height: number;
}

/**
 * Rasterize an image file onto a canvas (white background, longest edge capped)
 * and encode it as a JPEG data URL sized for the transcription request.
 */
export async function resizeImageToDataUrl(file: File): Promise<ResizedImage> {
  if (!isSupportedImageFile(file)) {
    throw new ImageProcessingError(
      "unsupported_type",
      "Only JPEG, PNG, WebP, and GIF images are supported.",
    );
  }
  if (file.size > MAX_IMAGE_INPUT_BYTES) {
    throw new ImageProcessingError("too_large", "The image file is too large.");
  }

  let loaded: Awaited<ReturnType<typeof loadImageSource>>;
  try {
    loaded = await loadImageSource(file);
  } catch {
    throw new ImageProcessingError("decode_failed", "The image could not be loaded.");
  }

  try {
    const target = computeTargetSize(loaded.width, loaded.height);
    const canvas = document.createElement("canvas");
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new ImageProcessingError("decode_failed", "Canvas is unavailable in this browser.");
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.drawImage(loaded.source, 0, 0, target.width, target.height);

    let blob: Blob | null = null;
    for (const quality of [0.85, 0.7, 0.55]) {
      blob = await canvasToBlob(canvas, quality);
      if (blob && blob.size <= MAX_IMAGE_BYTES) break;
    }
    if (!blob || blob.size > MAX_IMAGE_BYTES) {
      throw new ImageProcessingError(
        "too_large",
        "The resized image is still too large to send. Try a smaller image.",
      );
    }

    return {
      dataUrl: await blobToDataUrl(blob),
      previewUrl: URL.createObjectURL(blob),
      width: target.width,
      height: target.height,
    };
  } finally {
    loaded.cleanup();
  }
}
