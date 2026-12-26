/** OpenAI-compatible speech client: transcription, and synthesis in one piece or as a stream. */

import {
  type ErrorRedactionContext,
  isConnectError,
  isRedirectError,
  isTimeoutError,
  LLMClientError,
  parseRetryAfterSeconds,
  sanitizeErrorText,
} from "./llmErrors.ts";
import {
  buildHeaders,
  discardBody,
  extractErrorMessage,
  MAX_SSE_LINE_BUFFER_CHARS,
  MAX_UPSTREAM_JSON_BYTES,
  readBoundedBytes,
  readBoundedText,
} from "./upstreamHttp.ts";

const MAX_UPSTREAM_AUDIO_BYTES = 32 * 1024 * 1024;
/**
 * Relayed PCM is never held in memory, so this only stops a runaway upstream: about 46 minutes
 * of 24 kHz mono, well over what MAX_SPEECH_TEXT_CHARS of text takes to read.
 */
const MAX_UPSTREAM_PCM_STREAM_BYTES = 128 * 1024 * 1024;

export interface TranscribeAudioParams {
  baseUrl: string;
  model: string;
  /** Raw audio bytes recorded in the browser. */
  audioData: Uint8Array;
  mimeType: string;
  filename?: string;
  /** Optional Whisper language hint such as `ja` or `en`. */
  language?: string;
  apiKey?: string;
  extraHeaders?: Readonly<Record<string, string>>;
  timeoutSeconds?: number;
  providerLabel?: string;
  signal?: AbortSignal;
}

export interface TranscribeAudioResult {
  text: string;
}

function audioFilenameForMime(mimeType: string): string {
  const mime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const subtype = mime.startsWith("audio/") ? mime.slice("audio/".length) : "webm";
  switch (subtype) {
    case "mpeg":
    case "mp3":
      return "audio.mp3";
    case "mp4":
    case "m4a":
    case "x-m4a":
      return "audio.m4a";
    case "wav":
    case "x-wav":
      return "audio.wav";
    case "ogg":
      return "audio.ogg";
    case "flac":
      return "audio.flac";
    default:
      return "audio.webm";
  }
}

function mapAudioRequestError(
  err: unknown,
  context: {
    providerLabel: string;
    timeoutSeconds: number;
    timeoutSignal: AbortSignal;
    signal?: AbortSignal;
  },
): unknown {
  if (err instanceof LLMClientError) return err;
  if (context.signal?.aborted && !context.timeoutSignal.aborted) return err;
  if (isTimeoutError(err) || context.timeoutSignal.aborted) {
    return new LLMClientError(
      `Timed out while communicating with "${context.providerLabel}" (${context.timeoutSeconds}s).`,
      null,
      "timeout",
    );
  }
  if (isRedirectError(err)) {
    return new LLMClientError(
      `Received an unexpected redirect from "${context.providerLabel}".`,
      null,
      "redirect",
    );
  }
  if (isConnectError(err)) {
    return new LLMClientError(
      `Failed to connect to "${context.providerLabel}". Please check the server status.`,
      null,
      "connect",
    );
  }
  return new LLMClientError(
    `An error occurred while communicating with "${context.providerLabel}".`,
    null,
    "unknown",
  );
}

/** Transcribe recorded speech with an OpenAI-compatible `/audio/transcriptions` endpoint. */
export async function transcribeAudio(
  {
    baseUrl,
    model,
    audioData,
    mimeType,
    filename,
    language,
    apiKey = "",
    extraHeaders,
    timeoutSeconds = 120,
    providerLabel = "LLM provider",
    signal,
  }: TranscribeAudioParams,
  fetchFn: typeof fetch = fetch,
): Promise<TranscribeAudioResult> {
  const url = `${baseUrl.replace(/\/+$/, "")}/audio/transcriptions`;
  const headers = buildHeaders(apiKey, extraHeaders, { contentType: null });
  const audioCopy = new Uint8Array(audioData.byteLength);
  audioCopy.set(audioData);
  const form = new FormData();
  form.append("model", model);
  form.append(
    "file",
    new Blob([audioCopy], { type: mimeType }),
    filename ?? audioFilenameForMime(mimeType),
  );
  form.append("response_format", "json");
  const languageHint = language?.trim();
  if (languageHint) {
    form.append("language", languageHint);
  }

  const timeoutSignal = AbortSignal.timeout(timeoutSeconds * 1000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const redactionCtx: ErrorRedactionContext = { baseUrl, apiKey, extraHeaders };

  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: form,
      redirect: "error",
      signal: combinedSignal,
    });
    if (response.status >= 400) {
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
      const detail = await extractErrorMessage(response, redactionCtx);
      throw new LLMClientError(
        `Error from "${providerLabel}" (${response.status}): ${detail}`,
        response.status,
        "upstream_http",
        retryAfterSeconds,
      );
    }

    const rawText = await readBoundedText(response, MAX_UPSTREAM_JSON_BYTES);
    let payload: unknown;
    try {
      payload = JSON.parse(rawText);
    } catch {
      throw new LLMClientError(
        `Unable to parse transcription response from "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new LLMClientError(
        `Unable to parse transcription response from "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    const text = (payload as Record<string, unknown>).text;
    if (typeof text !== "string") {
      throw new LLMClientError(
        `Unable to parse transcription response from "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    return { text };
  } catch (err) {
    throw mapAudioRequestError(err, {
      providerLabel,
      timeoutSeconds,
      timeoutSignal,
      signal,
    });
  }
}

export interface SynthesizeSpeechParams {
  baseUrl: string;
  model: string;
  input: string;
  voice: string;
  /** Optional language hint sent to providers that support it (e.g. Qwen3-TTS). */
  language?: string;
  /** Optional style/tone instruction sent to providers that support it (e.g. Qwen3-TTS, OpenAI). */
  instructions?: string;
  responseFormat?: string;
  apiKey?: string;
  extraHeaders?: Readonly<Record<string, string>>;
  timeoutSeconds?: number;
  providerLabel?: string;
  signal?: AbortSignal;
}

export interface SynthesizedSpeech {
  audio: Uint8Array;
  contentType: string;
}

/** Synthesize speech with an OpenAI-compatible `/audio/speech` endpoint. */
export async function synthesizeSpeech(
  {
    baseUrl,
    model,
    input,
    voice,
    language,
    instructions,
    responseFormat = "mp3",
    apiKey = "",
    extraHeaders,
    timeoutSeconds = 120,
    providerLabel = "LLM provider",
    signal,
  }: SynthesizeSpeechParams,
  fetchFn: typeof fetch = fetch,
): Promise<SynthesizedSpeech> {
  const url = `${baseUrl.replace(/\/+$/, "")}/audio/speech`;
  const headers = buildHeaders(apiKey, extraHeaders, {
    accept: "audio/mpeg, audio/wav, audio/ogg, application/octet-stream, application/json",
  });
  const languageHint = language?.trim();
  const instructionsText = instructions?.trim();
  const body: Record<string, string> = {
    model,
    input,
    voice,
    response_format: responseFormat,
  };
  if (languageHint) {
    body.language = languageHint;
  }
  if (instructionsText) {
    body.instructions = instructionsText;
  }
  const timeoutSignal = AbortSignal.timeout(timeoutSeconds * 1000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const redactionCtx: ErrorRedactionContext = { baseUrl, apiKey, extraHeaders };

  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: combinedSignal,
    });
    if (response.status >= 400) {
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
      const detail = await extractErrorMessage(response, redactionCtx);
      throw new LLMClientError(
        `Error from "${providerLabel}" (${response.status}): ${detail}`,
        response.status,
        "upstream_http",
        retryAfterSeconds,
      );
    }

    const rawContentType = response.headers.get("content-type") ?? "";
    const contentType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (contentType.includes("json") || contentType.startsWith("text/")) {
      await discardBody(response);
      throw new LLMClientError(
        `Unable to synthesize speech with "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    const audio = await readBoundedBytes(response, MAX_UPSTREAM_AUDIO_BYTES);
    if (audio.byteLength === 0) {
      throw new LLMClientError(
        `Received an empty audio response from "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    if (
      contentType &&
      !contentType.startsWith("audio/") &&
      contentType !== "application/octet-stream"
    ) {
      throw new LLMClientError(
        `Received an unexpected response from "${providerLabel}" while synthesizing speech.`,
        response.status,
        "parse",
      );
    }
    return { audio, contentType: contentType || "audio/mpeg" };
  } catch (err) {
    throw mapAudioRequestError(err, {
      providerLabel,
      timeoutSeconds,
      timeoutSignal,
      signal,
    });
  }
}

export interface SynthesizeSpeechStreamParams {
  baseUrl: string;
  model: string;
  input: string;
  voice: string;
  /** Optional language hint sent to providers that support it (e.g. Qwen3-TTS). */
  language?: string;
  /** Optional style/tone instruction sent to providers that support it (e.g. Qwen3-TTS). */
  instructions?: string;
  apiKey?: string;
  extraHeaders?: Readonly<Record<string, string>>;
  timeoutSeconds?: number;
  providerLabel?: string;
  signal?: AbortSignal;
}

export interface SynthesizedSpeechStream {
  sampleRate: number;
  channels: number;
  contentType: "audio/pcm";
  stream: ReadableStream<Uint8Array>;
}

interface SpeechStreamAudioEvent {
  audio: Uint8Array;
  sampleRate: number;
  channels: number;
}

const DEFAULT_STREAMING_TTS_SAMPLE_RATE = 24000;
const DEFAULT_STREAMING_TTS_CHANNELS = 1;

/** Resolve the LiteLLM vLLM passthrough speech endpoint from the provider's OpenAI base URL. */
function resolveSpeechStreamUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (/\/v1$/i.test(trimmed)) {
    return `${trimmed.replace(/\/v1$/i, "")}/vllm/audio/speech`;
  }
  return `${trimmed}/vllm/audio/speech`;
}

function parsePositiveInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (parsed > 0) return parsed;
  }
  return null;
}

function streamingAudioErrorMessage(rawError: unknown): string {
  if (rawError && typeof rawError === "object") {
    const record = rawError as Record<string, unknown>;
    if (record.message !== undefined) return String(record.message);
    if (record.detail !== undefined) return String(record.detail);
  }
  if (rawError !== undefined && rawError !== null) return String(rawError);
  return "Unknown streaming error";
}

/**
 * Synthesize speech through a LiteLLM vLLM passthrough SSE endpoint that streams base64
 * PCM16 deltas (`speech.audio.delta`). Yields raw PCM bytes together with their format.
 */
async function* streamSynthesizedSpeechEvents(
  {
    baseUrl,
    model,
    input,
    voice,
    language,
    instructions,
    apiKey = "",
    extraHeaders,
    timeoutSeconds = 120,
    providerLabel = "LLM provider",
    signal,
  }: SynthesizeSpeechStreamParams,
  fetchFn: typeof fetch = fetch,
): AsyncGenerator<SpeechStreamAudioEvent> {
  const url = resolveSpeechStreamUrl(baseUrl);
  const headers = buildHeaders(apiKey, extraHeaders, {
    accept: "text/event-stream, application/json",
  });
  const languageHint = language?.trim();
  const instructionsText = instructions?.trim();
  const body: Record<string, string | boolean> = {
    model,
    input,
    voice,
    response_format: "pcm",
    stream: true,
    stream_format: "sse",
  };
  if (languageHint) {
    body.language = languageHint;
  }
  if (instructionsText) {
    body.instructions = instructionsText;
  }
  const redactionCtx: ErrorRedactionContext = { baseUrl, apiKey, extraHeaders };

  const upstreamAbort = new AbortController();
  let timedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };
  const resetIdleTimer = () => {
    clearIdleTimer();
    idleTimer = setTimeout(() => {
      timedOut = true;
      upstreamAbort.abort(new Error("Upstream read timeout"));
    }, Math.max(5, timeoutSeconds) * 1000);
  };
  const onExternalAbort = () => {
    upstreamAbort.abort(signal?.reason);
  };
  if (signal) {
    if (signal.aborted) upstreamAbort.abort(signal.reason);
    else signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    resetIdleTimer();
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: upstreamAbort.signal,
    });
    if (response.status >= 400) {
      // The idle timer still runs here, so an error body that stalls cannot hang the request.
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
      const detail = await extractErrorMessage(response, redactionCtx);
      throw new LLMClientError(
        `Error from "${providerLabel}" (${response.status}): ${detail}`,
        response.status,
        "upstream_http",
        retryAfterSeconds,
      );
    }
    clearIdleTimer();
    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.includes("text/event-stream")) {
      await discardBody(response);
      throw new LLMClientError(
        `Unable to synthesize speech with "${providerLabel}".`,
        response.status,
        "parse",
      );
    }
    if (!response.body) {
      throw new LLMClientError(
        `Received an empty audio response from "${providerLabel}".`,
        response.status,
        "parse",
      );
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let lineBuffer = "";
    let sampleRate = 0;
    let channels = 0;
    let audioBytesTotal = 0;
    let sawAudio = false;
    let sawDone = false;

    const processLine = function* (rawLine: string): Generator<SpeechStreamAudioEvent> {
      const line = rawLine.trim();
      if (!line || line.startsWith(":") || !line.startsWith("data:")) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr) return;
      if (dataStr === "[DONE]") {
        sawDone = true;
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(dataStr);
      } catch {
        return;
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
      const record = payload as Record<string, unknown>;
      const type = typeof record.type === "string" ? record.type : "";
      if (record.error || type === "error") {
        const message = sanitizeErrorText(
          streamingAudioErrorMessage(record.error ?? record.message ?? record.detail),
          redactionCtx,
        );
        throw new LLMClientError(`Streaming error occurred: ${message}`, null, "stream");
      }
      if (type === "speech.audio.done" || type === "done") {
        sawDone = true;
        return;
      }
      if (type !== "speech.audio.delta" && typeof record.audio !== "string") {
        return;
      }

      const responseFormat =
        typeof record.response_format === "string"
          ? record.response_format.trim().toLowerCase()
          : "";
      if (responseFormat && responseFormat !== "pcm") {
        throw new LLMClientError(
          `Received unsupported streaming audio format from "${providerLabel}".`,
          null,
          "parse",
        );
      }
      const reportedRate = parsePositiveInteger(record.sample_rate);
      const reportedChannels = parsePositiveInteger(record.channels);
      if (sampleRate === 0) {
        sampleRate = reportedRate ?? DEFAULT_STREAMING_TTS_SAMPLE_RATE;
      }
      if (channels === 0) {
        channels = reportedChannels ?? DEFAULT_STREAMING_TTS_CHANNELS;
      }
      if (reportedRate !== null && reportedRate !== sampleRate) {
        throw new LLMClientError(
          `Received inconsistent audio format from "${providerLabel}".`,
          null,
          "parse",
        );
      }
      if (reportedChannels !== null && reportedChannels !== channels) {
        throw new LLMClientError(
          `Received inconsistent audio format from "${providerLabel}".`,
          null,
          "parse",
        );
      }
      if (typeof record.audio !== "string" || record.audio.length === 0) return;

      const decoded = Buffer.from(record.audio, "base64");
      if (decoded.byteLength === 0) return;
      audioBytesTotal += decoded.byteLength;
      if (audioBytesTotal > MAX_UPSTREAM_PCM_STREAM_BYTES) {
        throw new LLMClientError(
          `Response from "${providerLabel}" exceeded maximum allowed size.`,
          null,
          "parse",
        );
      }
      sawAudio = true;
      yield { audio: Uint8Array.from(decoded), sampleRate, channels };
    };

    while (true) {
      if (upstreamAbort.signal.aborted) {
        await reader.cancel().catch(() => {});
        throw upstreamAbort.signal.reason ?? new Error("Upstream stream aborted");
      }
      resetIdleTimer();
      const { value, done } = await reader.read();
      clearIdleTimer();
      if (done) break;
      if (upstreamAbort.signal.aborted) {
        await reader.cancel().catch(() => {});
        throw upstreamAbort.signal.reason ?? new Error("Upstream stream aborted");
      }

      const scanFrom = lineBuffer.length;
      lineBuffer += decoder.decode(value, { stream: true });
      if (lineBuffer.length > MAX_SSE_LINE_BUFFER_CHARS) {
        await reader.cancel().catch(() => {});
        throw new LLMClientError(
          `Upstream response from "${providerLabel}" exceeded maximum line buffer size.`,
          null,
          "stream",
        );
      }
      let lineStart = 0;
      let newlineIdx = lineBuffer.indexOf("\n", scanFrom);
      while (newlineIdx !== -1) {
        const rawLine = lineBuffer.slice(lineStart, newlineIdx);
        lineStart = newlineIdx + 1;
        for (const event of processLine(rawLine)) {
          yield event;
        }
        newlineIdx = lineBuffer.indexOf("\n", lineStart);
      }
      if (lineStart > 0) {
        lineBuffer = lineBuffer.slice(lineStart);
      }
    }

    lineBuffer += decoder.decode();
    if (lineBuffer.trim()) {
      for (const rawLine of lineBuffer.split("\n")) {
        for (const event of processLine(rawLine)) {
          yield event;
        }
      }
    }

    if (!sawAudio) {
      throw new LLMClientError(
        `Received an empty audio response from "${providerLabel}".`,
        null,
        "parse",
      );
    }
    if (!sawDone) {
      throw new LLMClientError(
        `Response from "${providerLabel}" ended before it was complete.`,
        null,
        "stream",
      );
    }
  } catch (err) {
    if (err instanceof LLMClientError) throw err;
    // Not a normal end: the audio sent so far is incomplete.
    if (signal?.aborted && !timedOut) throw signal.reason ?? err;
    if (timedOut || isTimeoutError(err)) {
      throw new LLMClientError(
        `Response from "${providerLabel}" timed out (${timeoutSeconds}s).`,
        null,
        "timeout",
      );
    }
    if (isRedirectError(err)) {
      throw new LLMClientError(
        `Received an unexpected redirect from "${providerLabel}".`,
        null,
        "redirect",
      );
    }
    if (isConnectError(err)) {
      throw new LLMClientError(
        `Failed to connect to "${providerLabel}". Please check the server status.`,
        null,
        "connect",
      );
    }
    throw new LLMClientError(
      `An error occurred while communicating with "${providerLabel}".`,
      null,
      "unknown",
    );
  } finally {
    clearIdleTimer();
    if (signal) signal.removeEventListener("abort", onExternalAbort);
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

/**
 * Open a streaming speech synthesis request. Resolves once the first PCM chunk arrives so the
 * caller can send response headers, then relays the remaining chunks with backpressure.
 */
export async function openSynthesizedSpeechStream(
  params: SynthesizeSpeechStreamParams,
  fetchFn: typeof fetch = fetch,
): Promise<SynthesizedSpeechStream> {
  const providerLabel = params.providerLabel ?? "LLM provider";
  // An async generator only handles return() after its pending read settles, so cancelling has to
  // abort that read itself.
  const cancelController = new AbortController();
  const events = streamSynthesizedSpeechEvents(
    {
      ...params,
      signal: params.signal
        ? AbortSignal.any([params.signal, cancelController.signal])
        : cancelController.signal,
    },
    fetchFn,
  );
  let first: IteratorResult<SpeechStreamAudioEvent>;
  try {
    first = await events.next();
  } catch (err) {
    await events.return(undefined).catch(() => {});
    throw err;
  }
  if (first.done) {
    await events.return(undefined).catch(() => {});
    throw new LLMClientError(
      `Received an empty audio response from "${providerLabel}".`,
      null,
      "parse",
    );
  }

  const { sampleRate, channels } = first.value;
  let pendingFirst: Uint8Array | null = first.value.audio;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (pendingFirst) {
        const chunk = pendingFirst;
        pendingFirst = null;
        controller.enqueue(chunk);
        return;
      }
      try {
        while (true) {
          const next = await events.next();
          if (next.done) {
            controller.close();
            return;
          }
          if (next.value.sampleRate !== sampleRate || next.value.channels !== channels) {
            throw new LLMClientError(
              `Received inconsistent audio format from "${providerLabel}".`,
              null,
              "parse",
            );
          }
          if (next.value.audio.byteLength > 0) {
            controller.enqueue(next.value.audio);
            return;
          }
        }
      } catch (err) {
        controller.error(err);
      }
    },
    async cancel() {
      cancelController.abort();
      await events.return(undefined).catch(() => {});
    },
  });

  return { sampleRate, channels, contentType: "audio/pcm", stream };
}
