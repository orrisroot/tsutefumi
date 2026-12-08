import { describe, expect, it } from "vitest";
import { createLogger, parseLogFormat, parseLogLevel } from "../services/logger.ts";

describe("structured logger", () => {
  it("parses log level and format with safe fallbacks", () => {
    expect(parseLogLevel("DEBUG")).toBe("debug");
    expect(parseLogLevel("silent")).toBe("silent");
    expect(parseLogLevel("invalid", "warn")).toBe("warn");
    expect(parseLogFormat("pretty")).toBe("pretty");
    expect(parseLogFormat("JSON")).toBe("json");
    expect(parseLogFormat("xml", "json")).toBe("json");
  });

  it("emits structured JSON lines and redacts sensitive fields and user text", () => {
    const infoLines: string[] = [];
    const warnLines: string[] = [];
    const errorLines: string[] = [];

    const logger = createLogger({
      level: "info",
      format: "json",
      now: () => "2026-12-07T07:00:00.000Z",
      writeInfo: (line) => infoLines.push(line),
      writeWarn: (line) => warnLines.push(line),
      writeError: (line) => errorLines.push(line),
    });

    logger.debug("ignored.debug", { foo: "bar" });
    logger.info("llm.stream.completed", {
      provider_id: "local",
      api_key: "sk-secret",
      provider_api_key: "sk-secret-2",
      base_url: "http://10.0.0.1/v1",
      source_text: "confidential body",
      custom_instruction: "private tone",
      question: "private question",
      question_chars: 16,
      prompt_tokens: 42,
      total_tokens: 100,
      duration_ms: 123.4,
    });
    logger.warn("llm.stream.empty", { provider_id: "local" });
    logger.error("server.error", { error: new Error("boom") });

    expect(infoLines).toHaveLength(1);
    const parsedInfo = JSON.parse(infoLines[0] ?? "{}") as Record<string, unknown>;
    expect(parsedInfo).toEqual({
      timestamp: "2026-12-07T07:00:00.000Z",
      level: "info",
      event: "llm.stream.completed",
      provider_id: "local",
      api_key: "[REDACTED]",
      provider_api_key: "[REDACTED]",
      base_url: "[REDACTED]",
      source_text: "[REDACTED]",
      custom_instruction: "[REDACTED]",
      question: "[REDACTED]",
      question_chars: 16,
      prompt_tokens: 42,
      total_tokens: 100,
      duration_ms: 123.4,
    });

    expect(warnLines).toHaveLength(1);
    expect(errorLines).toHaveLength(1);
    const parsedErr = JSON.parse(errorLines[0] ?? "{}") as {
      error: { name: string; message: string };
    };
    expect(parsedErr.error).toEqual({ name: "Error", message: "boom" });

    // Secrets embedded in Error.message must be scrubbed as well
    logger.error("server.secret_err", {
      error: new Error(
        "Failed with Bearer topsecret123 sk-abcdef123456 https://user:pass@llm.local/v1",
      ),
    });
    const secretErrLine = errorLines[1] ?? "";
    expect(secretErrLine).not.toContain("topsecret123");
    expect(secretErrLine).not.toContain("sk-abcdef123456");
    expect(secretErrLine).not.toContain("user:pass");
    expect(secretErrLine).toContain("[REDACTED]");
  });

  it("supports pretty format and silent level", () => {
    const lines: string[] = [];
    const prettyLogger = createLogger({
      level: "debug",
      format: "pretty",
      now: () => "2026-12-07T07:00:00.000Z",
      writeInfo: (line) => lines.push(line),
    });

    prettyLogger.info("http.request", { method: "POST", status: 200, path: "/api/translate" });
    expect(lines[0]).toBe(
      "[2026-12-07T07:00:00.000Z] INFO  http.request method=POST status=200 path=/api/translate",
    );

    // Control characters (e.g. ANSI escape codes) must be JSON-escaped in pretty mode
    prettyLogger.info("http.request", { path: "/api/\u001b[31mred" });
    expect(lines[1]).toContain('path="/api/\\u001b[31mred"');

    const silentLines: string[] = [];
    const silentLogger = createLogger({
      level: "silent",
      writeInfo: (line) => silentLines.push(line),
      writeWarn: (line) => silentLines.push(line),
      writeError: (line) => silentLines.push(line),
    });
    silentLogger.error("fatal", { code: 500 });
    expect(silentLines).toHaveLength(0);
  });
});
