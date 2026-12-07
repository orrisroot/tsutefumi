import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import {
  DEFAULT_APP_META,
  MAX_API_BODY_BYTES,
  MAX_QA_CONTEXT_MESSAGES,
} from "../../shared/constants.ts";
import type { ModelInfo, QAStreamEvent, TranslateStreamEvent } from "../../shared/types.ts";
import {
  type ConcurrencyLimitOptions,
  FixedWindowRateLimiter,
  getClientIp,
  isJsonContentType,
  isSameOriginOrAllowed,
  type RateLimitOptions,
  StreamConcurrencyLimiter,
} from "../security.ts";
import {
  fetchModels as defaultFetchModels,
  streamChatCompletion as defaultStreamChatCompletion,
  type FetchModelsParams,
  LLMClientError,
  type StreamChatCompletionParams,
  type StreamEvent,
} from "../services/llmClient.ts";
import { buildQaMessages, buildTranslationMessages } from "../services/prompts.ts";
import {
  getProvider,
  loadProviders,
  type ProviderRegistryOptions,
  ProviderResolutionError,
  resolveProviderAndModel,
  toPublicProvider,
} from "../services/providerRegistry.ts";
import { validateQaRequest, validateTranslateRequest } from "../validation.ts";

export interface ApiSecurityOptions {
  maxBodyBytes?: number;
  trustProxy?: boolean;
  corsAllowedOrigins?: readonly string[];
  corsAllowAllOrigins?: boolean;
  rateLimit?: Partial<RateLimitOptions>;
  concurrencyLimit?: Partial<ConcurrencyLimitOptions>;
}

export interface ApiDeps {
  registry: ProviderRegistryOptions;
  fetchModels?: (params: FetchModelsParams) => Promise<ModelInfo[]>;
  streamChatCompletion?: (params: StreamChatCompletionParams) => AsyncGenerator<StreamEvent>;
  security?: ApiSecurityOptions;
}

async function parseJsonBody(req: Request): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    const data: unknown = await req.json();
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

function buildEmptyResponseMessage(
  kind: "translation" | "qa",
  finishReason: string | null,
  hasReasoning: boolean,
): string {
  const normalizedReason = (finishReason ?? "").trim().toLowerCase();
  if (normalizedReason === "length" || normalizedReason === "max_tokens") {
    if (hasReasoning) {
      return kind === "qa"
        ? "The model reached the token limit while reasoning before generating an answer. Increase or clear qa_max_tokens / max_tokens in providers.json, or try another model."
        : "The model reached the token limit while reasoning before generating a translation. Increase or clear max_tokens in providers.json, or try another model.";
    }
    return kind === "qa"
      ? "The model reached the token limit before generating an answer. Increase or clear qa_max_tokens / max_tokens in providers.json, or try another model."
      : "The model reached the token limit before generating a translation. Increase or clear max_tokens in providers.json, or try another model.";
  }
  if (normalizedReason === "content_filter") {
    return "The response was blocked by the model's content filter.";
  }
  if (hasReasoning) {
    return kind === "qa"
      ? "The model only returned reasoning output without a final answer. Please retry or try another model."
      : "The model only returned reasoning output without a translation. Please retry or try another model.";
  }
  return kind === "qa"
    ? "The model returned an empty response."
    : "The model returned an empty translation. Please select another model or check your input.";
}

export function createApiRoutes(deps: ApiDeps): Hono {
  const api = new Hono({ strict: false });
  const fetchModelsFn = deps.fetchModels ?? defaultFetchModels;
  const streamChatFn = deps.streamChatCompletion ?? defaultStreamChatCompletion;

  const sec = deps.security ?? {};
  const maxBodyBytes = sec.maxBodyBytes ?? MAX_API_BODY_BYTES;
  const trustProxy = sec.trustProxy ?? false;
  const corsAllowedOrigins = sec.corsAllowedOrigins ?? [];
  const corsAllowAllOrigins = sec.corsAllowAllOrigins ?? false;

  const rateLimiter = new FixedWindowRateLimiter({
    windowSeconds: sec.rateLimit?.windowSeconds ?? 60,
    maxRequests: sec.rateLimit?.maxRequests ?? 60,
    now: sec.rateLimit?.now,
  });

  const concurrencyLimiter = new StreamConcurrencyLimiter({
    maxGlobal: sec.concurrencyLimit?.maxGlobal ?? 10,
    maxPerIp: sec.concurrencyLimit?.maxPerIp ?? 3,
  });

  const enforceBodyLimit = bodyLimit({
    maxSize: maxBodyBytes,
    onError: (c) => c.json({ detail: "Request body is too large." }, 413),
  });

  const enforcePostGuards: MiddlewareHandler = async (c, next) => {
    const originCheck = isSameOriginOrAllowed(c, {
      corsAllowedOrigins,
      corsAllowAllOrigins,
      trustProxy,
    });
    if (!originCheck.allowed) {
      return c.json({ detail: originCheck.reason }, 403);
    }

    if (!isJsonContentType(c.req.header("content-type"))) {
      return c.json({ detail: "Content-Type must be application/json." }, 415);
    }

    await next();
  };

  const checkRateLimit = (c: Context): Response | null => {
    const clientIp = getClientIp(c, trustProxy);
    const result = rateLimiter.consume(clientIp);
    if (!result.allowed) {
      c.header("Retry-After", String(result.retryAfterSeconds));
      return c.json({ detail: "Rate limit exceeded. Please try again later." }, 429);
    }
    return null;
  };

  api.get("/health", (c) => c.json({ status: "ok" }));

  api.get("/meta", (c) => c.json(DEFAULT_APP_META));

  api.get("/providers", (c) => {
    const providers = loadProviders(deps.registry).map(toPublicProvider);
    return c.json(providers);
  });

  api.all("/providers", (c) => {
    c.header("Allow", "GET, HEAD");
    return c.json({ detail: "Method Not Allowed" }, 405);
  });

  api.get("/providers/:providerId/models", async (c) => {
    const limited = checkRateLimit(c);
    if (limited) return limited;

    const providerId = c.req.param("providerId");
    const provider = getProvider(deps.registry, providerId);
    if (!provider) {
      return c.json({ detail: "The specified LLM provider was not found." }, 404);
    }

    const staticModels: ModelInfo[] = provider.models.map((id) => ({ id, owned_by: "" }));
    if (!provider.discoverModels) {
      return c.json({ models: staticModels });
    }

    let discovered: ModelInfo[];
    try {
      discovered = await fetchModelsFn({
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey,
        extraHeaders: provider.extraHeaders,
        timeoutSeconds: Math.min(provider.timeoutSeconds, 30),
        providerLabel: provider.name,
        signal: c.req.raw.signal,
      });
    } catch (err) {
      if (err instanceof LLMClientError) {
        if (staticModels.length > 0) {
          return c.json({ models: staticModels, warning: err.message });
        }
        return c.json({ detail: err.message }, 502);
      }
      return c.json({ detail: "An unexpected error occurred while fetching models." }, 502);
    }

    const merged: ModelInfo[] = [];
    const seen = new Set<string>();
    for (const item of [...staticModels, ...discovered]) {
      if (item.id && !seen.has(item.id)) {
        seen.add(item.id);
        merged.push(item);
      }
    }

    return c.json({ models: merged });
  });

  api.post("/translate/stream", enforcePostGuards, enforceBodyLimit, async (c) => {
    const limited = checkRateLimit(c);
    if (limited) return limited;

    const parsedBody = await parseJsonBody(c.req.raw);
    if (!parsedBody.ok) {
      return c.json({ detail: "Invalid JSON request body." }, 400);
    }

    const validated = validateTranslateRequest(parsedBody.data);
    if (!validated.ok) {
      return c.json(validated.errors, 400);
    }

    const data = validated.data;
    let provider: ReturnType<typeof resolveProviderAndModel>["provider"];
    let model: string;
    try {
      ({ provider, model } = resolveProviderAndModel(deps.registry, data.provider_id, data.model));
    } catch (err) {
      if (err instanceof ProviderResolutionError) {
        return c.json({ detail: err.message }, 400);
      }
      throw err;
    }

    const clientIp = getClientIp(c, trustProxy);
    const releaseSlot = concurrencyLimiter.acquire(clientIp);
    if (!releaseSlot) {
      c.header("Retry-After", "5");
      return c.json(
        {
          detail:
            "Too many concurrent translation or Q&A requests. Please wait a moment and try again.",
        },
        429,
      );
    }

    const messages = buildTranslationMessages({
      sourceText: data.source_text,
      sourceLang: data.source_lang,
      targetLang: data.target_lang,
      tone: data.tone,
      customInstruction: data.custom_instruction,
      previousTranslation: data.previous_translation,
    });

    c.header("X-Accel-Buffering", "no");
    c.header("Cache-Control", "no-cache");

    try {
      return streamSSE(c, async (stream) => {
        const abortController = new AbortController();
        stream.onAbort(() => {
          abortController.abort();
          releaseSlot();
        });

        const sendEvent = async (payload: TranslateStreamEvent) => {
          await stream.writeSSE({ data: JSON.stringify(payload) });
        };

        try {
          await sendEvent({
            type: "start",
            provider_id: provider.id,
            provider_name: provider.name,
            model,
          });

          const contentParts: string[] = [];
          const reasoningParts: string[] = [];
          let finishReason: string | null = null;

          for await (const evt of streamChatFn({
            baseUrl: provider.baseUrl,
            model,
            messages,
            apiKey: provider.apiKey,
            temperature: provider.temperature,
            maxTokens: provider.maxTokens,
            timeoutSeconds: provider.timeoutSeconds,
            extraHeaders: provider.extraHeaders,
            providerLabel: provider.name,
            signal: abortController.signal,
          })) {
            if (stream.aborted || abortController.signal.aborted) {
              return;
            }
            if (evt.kind === "finish") {
              finishReason = evt.finishReason;
            } else if (evt.kind === "reasoning") {
              reasoningParts.push(evt.text);
              await sendEvent({ type: "reasoning", delta: evt.text });
            } else if (evt.kind === "promote_to_reasoning") {
              if (contentParts.length > 0) {
                reasoningParts.push(...contentParts);
                contentParts.length = 0;
              }
              if (evt.text) {
                reasoningParts.push(evt.text);
              }
              await sendEvent({ type: "promote_to_reasoning", delta: evt.text });
            } else {
              contentParts.push(evt.text);
              await sendEvent({ type: "content", delta: evt.text });
            }
          }

          if (stream.aborted || abortController.signal.aborted) {
            return;
          }

          const translatedText = contentParts.join("").trim();
          const reasoningText = reasoningParts.join("").trim();

          if (!translatedText) {
            console.warn(
              `Empty translation response from provider=${provider.id} model=${model} finish_reason=${finishReason ?? "unknown"} reasoning_chars=${reasoningText.length} max_tokens=${provider.maxTokens ?? "unset"}`,
            );
            await sendEvent({
              type: "error",
              message: buildEmptyResponseMessage(
                "translation",
                finishReason,
                Boolean(reasoningText),
              ),
            });
            return;
          }

          await sendEvent({
            type: "done",
            result: {
              provider_id: provider.id,
              provider_name: provider.name,
              model_name: model,
              translated_text: translatedText,
              reasoning_text: reasoningText,
            },
          });
        } catch (err) {
          if (stream.aborted || abortController.signal.aborted) {
            return;
          }
          if (err instanceof LLMClientError) {
            await sendEvent({ type: "error", message: err.message });
          } else {
            console.error("Unexpected error in /api/translate/stream:", err);
            await sendEvent({
              type: "error",
              message: "An unexpected error occurred while generating the translation.",
            });
          }
        } finally {
          releaseSlot();
        }
      });
    } catch (err) {
      releaseSlot();
      throw err;
    }
  });

  api.post("/qa/stream", enforcePostGuards, enforceBodyLimit, async (c) => {
    const limited = checkRateLimit(c);
    if (limited) return limited;

    const parsedBody = await parseJsonBody(c.req.raw);
    if (!parsedBody.ok) {
      return c.json({ detail: "Invalid JSON request body." }, 400);
    }

    const validated = validateQaRequest(parsedBody.data);
    if (!validated.ok) {
      return c.json(validated.errors, 400);
    }

    const data = validated.data;
    let provider: ReturnType<typeof resolveProviderAndModel>["provider"];
    let model: string;
    try {
      ({ provider, model } = resolveProviderAndModel(deps.registry, data.provider_id, data.model));
    } catch (err) {
      if (err instanceof ProviderResolutionError) {
        return c.json({ detail: err.message }, 400);
      }
      throw err;
    }

    const clientIp = getClientIp(c, trustProxy);
    const releaseSlot = concurrencyLimiter.acquire(clientIp);
    if (!releaseSlot) {
      c.header("Retry-After", "5");
      return c.json(
        {
          detail:
            "Too many concurrent translation or Q&A requests. Please wait a moment and try again.",
        },
        429,
      );
    }

    const pastMessages = data.past_messages.slice(-MAX_QA_CONTEXT_MESSAGES);
    const messages = buildQaMessages({
      sourceText: data.source_text,
      translatedText: data.translated_text,
      sourceLang: data.source_lang,
      targetLang: data.target_lang,
      tone: data.tone,
      customInstruction: data.custom_instruction,
      pastMessages,
      question: data.question,
      uiLang: data.ui_lang,
    });

    c.header("X-Accel-Buffering", "no");
    c.header("Cache-Control", "no-cache");

    try {
      return streamSSE(c, async (stream) => {
        const abortController = new AbortController();
        stream.onAbort(() => {
          abortController.abort();
          releaseSlot();
        });

        const sendEvent = async (payload: QAStreamEvent) => {
          await stream.writeSSE({ data: JSON.stringify(payload) });
        };

        try {
          await sendEvent({
            type: "start",
            provider_id: provider.id,
            provider_name: provider.name,
            model,
          });

          const contentParts: string[] = [];
          const reasoningParts: string[] = [];
          let finishReason: string | null = null;

          const qaMaxTokens = provider.qaMaxTokens ?? provider.maxTokens;

          for await (const evt of streamChatFn({
            baseUrl: provider.baseUrl,
            model,
            messages,
            apiKey: provider.apiKey,
            temperature: Math.min(Math.max(provider.temperature, 0.2), 0.8),
            maxTokens: qaMaxTokens,
            timeoutSeconds: provider.timeoutSeconds,
            extraHeaders: provider.extraHeaders,
            providerLabel: provider.name,
            signal: abortController.signal,
          })) {
            if (stream.aborted || abortController.signal.aborted) {
              return;
            }
            if (evt.kind === "finish") {
              finishReason = evt.finishReason;
            } else if (evt.kind === "reasoning") {
              reasoningParts.push(evt.text);
              await sendEvent({ type: "reasoning", delta: evt.text });
            } else if (evt.kind === "promote_to_reasoning") {
              if (contentParts.length > 0) {
                reasoningParts.push(...contentParts);
                contentParts.length = 0;
              }
              if (evt.text) {
                reasoningParts.push(evt.text);
              }
              await sendEvent({ type: "promote_to_reasoning", delta: evt.text });
            } else {
              contentParts.push(evt.text);
              await sendEvent({ type: "content", delta: evt.text });
            }
          }

          if (stream.aborted || abortController.signal.aborted) {
            return;
          }

          const answerText = contentParts.join("").trim();
          const reasoningText = reasoningParts.join("").trim();

          if (!answerText) {
            console.warn(
              `Empty Q&A response from provider=${provider.id} model=${model} finish_reason=${finishReason ?? "unknown"} reasoning_chars=${reasoningText.length} max_tokens=${qaMaxTokens ?? "unset"}`,
            );
            await sendEvent({
              type: "error",
              message: buildEmptyResponseMessage("qa", finishReason, Boolean(reasoningText)),
            });
            return;
          }

          await sendEvent({
            type: "done",
            result: {
              provider_id: provider.id,
              provider_name: provider.name,
              model_name: model,
              content: answerText,
              reasoning_text: reasoningText,
            },
          });
        } catch (err) {
          if (stream.aborted || abortController.signal.aborted) {
            return;
          }
          if (err instanceof LLMClientError) {
            await sendEvent({ type: "error", message: err.message });
          } else {
            console.error("Unexpected error in /api/qa/stream:", err);
            await sendEvent({
              type: "error",
              message: "An unexpected error occurred while generating the Q&A response.",
            });
          }
        } finally {
          releaseSlot();
        }
      });
    } catch (err) {
      releaseSlot();
      throw err;
    }
  });

  // Return JSON 404 for unmatched /api/* routes
  api.all("*", (c) => c.json({ detail: "Not Found" }, 404));

  return api;
}
