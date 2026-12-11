import { memo, Suspense } from "react";
import { lazyWithPreload } from "../utils/lazyWithPreload";
import { ErrorBoundary } from "./ErrorBoundary";
import type { MarkdownPreviewProps } from "./MarkdownPreview";

// The Markdown stack (react-markdown, remark-gfm, micromark, ...) is ~160 kB minified,
// so it lives in its own chunk instead of the initial bundle.
const markdownPreview = lazyWithPreload<MarkdownPreviewProps>(() =>
  import("./MarkdownPreview").then((m) => m.MarkdownPreview),
);

export const preloadMarkdownPreview = markdownPreview.preload;

function handleMarkdownChunkError(error: Error): void {
  console.warn("[LazyMarkdownPreview] Falling back to plain text:", error);
  markdownPreview.resetAfterError();
}

/**
 * MarkdownPreview loaded on demand. While its chunk loads, or if the fetch fails, the
 * content is shown as plain text (escaped by React), so nothing unsanitized is rendered.
 */
export const LazyMarkdownPreview = memo(function LazyMarkdownPreview({
  content,
  className = "",
}: MarkdownPreviewProps) {
  const plainText = <div className={`qa-markdown whitespace-pre-wrap ${className}`}>{content}</div>;
  return (
    <ErrorBoundary fallback={plainText} onError={handleMarkdownChunkError}>
      <Suspense fallback={plainText}>
        <markdownPreview.Component content={content} className={className} />
      </Suspense>
    </ErrorBoundary>
  );
});
