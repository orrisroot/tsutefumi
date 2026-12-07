/** Shared browser Blob file download utility with safe cleanup. */

export interface BlobDownloadParams {
  data: string | Uint8Array;
  mimeType: string;
  filename: string;
  revokeDelayMs?: number;
}

export function triggerBlobDownload({
  data,
  mimeType,
  filename,
  revokeDelayMs = 1500,
}: BlobDownloadParams): void {
  if (typeof document === "undefined" || typeof URL === "undefined") {
    return;
  }

  let blobPart: BlobPart;
  if (typeof data === "string") {
    blobPart = data;
  } else {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    blobPart = copy;
  }

  const blob = new Blob([blobPart], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), revokeDelayMs);
  }
}
