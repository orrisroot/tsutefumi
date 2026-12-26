import { useEffect } from "react";

/**
 * Ignores files dropped outside a drop area. The browser would open such a file in place of the
 * app, and the text or translated document on the page would be lost.
 */
export function usePreventFileDrop(): void {
  useEffect(() => {
    const ignoreFile = (event: DragEvent) => {
      // A drop area has already taken the file; dragged text still goes into text fields
      if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", ignoreFile);
    window.addEventListener("drop", ignoreFile);
    return () => {
      window.removeEventListener("dragover", ignoreFile);
      window.removeEventListener("drop", ignoreFile);
    };
  }, []);
}
