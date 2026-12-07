import { describe, expect, it } from "vitest";
import { sanitizeMarkdownUrl } from "../components/MarkdownPreview";
import { createStreamAccumulator } from "./streamAccumulator";

describe("sanitizeMarkdownUrl", () => {
  it("allows http, https, and mailto URLs while blocking unsafe or relative schemes", () => {
    expect(sanitizeMarkdownUrl("https://example.com/docs?q=1")).toBe(
      "https://example.com/docs?q=1",
    );
    expect(sanitizeMarkdownUrl("http://localhost:8000/guide")).toBe("http://localhost:8000/guide");
    expect(sanitizeMarkdownUrl("mailto:test@example.com")).toBe("mailto:test@example.com");

    expect(sanitizeMarkdownUrl("javascript:alert(1)")).toBe("");
    expect(sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>")).toBe("");
    expect(sanitizeMarkdownUrl("vbscript:msgbox(1)")).toBe("");
    expect(sanitizeMarkdownUrl("file:///etc/passwd")).toBe("");
    expect(sanitizeMarkdownUrl("irc://irc.example.com/room")).toBe("");
    expect(sanitizeMarkdownUrl("/relative/path")).toBe("");
    expect(sanitizeMarkdownUrl("   ")).toBe("");
  });
});

describe("createStreamAccumulator", () => {
  it("accumulates reasoning, content, promote_to_reasoning, and final overrides consistently", () => {
    const acc = createStreamAccumulator();

    expect(acc.applyDelta({ type: "content", delta: "draft thought" })).toEqual({
      content: "draft thought",
      reasoning: "",
    });
    expect(acc.applyDelta({ type: "promote_to_reasoning", delta: " end" })).toEqual({
      content: "",
      reasoning: "draft thought end",
    });
    expect(acc.applyDelta({ type: "reasoning", delta: "!" })).toEqual({
      content: "",
      reasoning: "draft thought end!",
    });
    expect(acc.applyDelta({ type: "content", delta: "Final answer" })).toEqual({
      content: "Final answer",
      reasoning: "draft thought end!",
    });
    expect(acc.setFinal("Cleaned answer", "Cleaned reasoning")).toEqual({
      content: "Cleaned answer",
      reasoning: "Cleaned reasoning",
    });
    expect(acc.snapshot()).toEqual({
      content: "Cleaned answer",
      reasoning: "Cleaned reasoning",
    });
  });
});
