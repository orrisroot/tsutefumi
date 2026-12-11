import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

// Block Markdown <img> tags to prevent external image data exfiltration from LLM output.
const DISALLOWED_MARKDOWN_ELEMENTS = ["img"];
const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

export function sanitizeMarkdownUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return SAFE_LINK_PROTOCOLS.has(parsed.protocol) ? parsed.href : "";
  } catch {
    return "";
  }
}

/**
 * Where a link leads, to show beside it: the host for web links (punycode for look-alike
 * international names, as `URL` gives it) and the address for mail links.
 */
export function describeLinkDestination(href: string): string {
  try {
    const parsed = new URL(href);
    return parsed.protocol === "mailto:" ? parsed.pathname : parsed.host;
  } catch {
    return "";
  }
}

/** The plain text inside a hast node. */
function hastText(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const { type, value, children } = node as { type?: unknown; value?: unknown; children?: unknown };
  if (type === "text" && typeof value === "string") return value;
  return Array.isArray(children) ? children.map(hastText).join("") : "";
}

const MARKDOWN_COMPONENTS: Components = {
  a: ({ node, href, children, ...props }) => {
    if (!href) {
      return <span>{children}</span>;
    }
    // Model output can word a link any way it likes: show where it really goes unless the
    // link text already says so, and the full URL on hover.
    const destination = describeLinkDestination(href);
    const showDestination =
      destination !== "" && !hastText(node).toLowerCase().includes(destination.toLowerCase());
    return (
      <>
        <a
          {...props}
          href={href}
          title={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-teal-700 underline underline-offset-2 hover:text-teal-900 dark:text-teal-400 dark:hover:text-teal-300"
        >
          {children}
        </a>
        {showDestination && (
          <span className="ml-1 text-[0.85em] text-slate-500 dark:text-slate-400">
            ({destination})
          </span>
        )}
      </>
    );
  },
  table: ({ node: _node, children, ...props }) => (
    <div className="overflow-x-auto">
      <table {...props}>{children}</table>
    </div>
  ),
};

export interface MarkdownPreviewProps {
  content: string;
  className?: string;
}

export const MarkdownPreview = memo(function MarkdownPreview({
  content,
  className = "",
}: MarkdownPreviewProps) {
  return (
    <div className={`qa-markdown ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        disallowedElements={DISALLOWED_MARKDOWN_ELEMENTS}
        urlTransform={sanitizeMarkdownUrl}
        components={MARKDOWN_COMPONENTS}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
