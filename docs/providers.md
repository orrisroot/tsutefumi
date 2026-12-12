# Provider Configuration Reference

TsuteFumi connects to LLM servers through a single backend-only JSON
configuration file. This document describes every field, default value, and
validation rule. For a quick start, see
[Backend Provider Configuration](../README.md#backend-provider-configuration) in
`README.md`.

- **Default file**: `./providers.json` (git-ignored), created from
  [`providers.example.json`](../providers.example.json).
- **Override path**: `LLM_PROVIDERS_FILE`.
- **Inline JSON**: `LLM_PROVIDERS_JSON` (takes precedence over the file).
- **Hot reload**: the file reloads automatically when its mtime, size, or inode
  changes; if a reload encounters invalid JSON, the last valid configuration
  remains active.
- **Top-level shape**: a JSON array of provider objects.

```bash
cp providers.example.json providers.json
```

Connection details (`base_url`, `api_key`, `extra_headers`) and real upstream
model IDs remain on the backend. The public `/api/providers` endpoint returns
only provider metadata, display names, and opaque model IDs.

## Contents

- [Provider fields](#provider-fields)
- [Model entries](#model-entries)
- [Variants](#variants)
- [Defaults and selection order](#defaults-and-selection-order)
- [Request settings and precedence](#request-settings-and-precedence)
- [Validation and warnings](#validation-and-warnings)
- [Opaque model IDs](#opaque-model-ids)
- [Examples](#examples)

## Provider fields

| Field                         | Type              | Default               | Description                                                                                                                              |
| ----------------------------- | ----------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                          | string            | _(required)_          | Unique backend identifier used by the client (`provider_id`) and in API routes (max 128 chars). Duplicates are skipped.                  |
| `name`                        | string            | _(required)_          | Display name shown in the provider selector.                                                                                             |
| `description`                 | string            | `""`                  | Optional tooltip text shown next to the provider selector.                                                                               |
| `base_url`                    | string            | _(required)_          | Base URL of the provider's API. See [base_url rules](#base_url-rules).                                                                   |
| `api_key`                     | string            | `""`                  | Sent as `Authorization: Bearer <api_key>` when non-empty; omitted when empty.                                                            |
| `models`                      | array             | `[]`                  | Curated model list. See [Model entries](#model-entries).                                                                                 |
| `discover_models`             | boolean           | `models.length === 0` | Fetch the upstream `/models` list in addition to configured models.                                                                      |
| `prompt_cache_key`            | boolean           | `true`                | Send a per-history top-level `prompt_cache_key`. Set `false` to opt out. See [Prompt caching](#prompt-caching).                          |
| `include_usage`               | boolean           | `true`                | Send `stream_options.include_usage` so streaming responses carry `usage`. Set `false` to opt out. See [Prompt caching](#prompt-caching). |
| `temperature`                 | number            | `0.3`                 | Clamped to `0.0`–`2.0`. Applies to every request kind (see [request settings](#request-settings-and-precedence)).                        |
| `max_tokens`                  | integer \| `null` | `null`                | Completion cap for translation and Markdown formatting. Leave `null` or omit to use the upstream default.                                |
| `qa_max_tokens`               | integer \| `null` | `null`                | Q&A completion cap. Uses `max_tokens` when unset.                                                                                        |
| `timeout_seconds`             | integer           | `120`                 | Upstream idle timeout, clamped to `5`–`600`. See [Timeouts](#timeouts).                                                                  |
| `rate_limit_cooldown_seconds` | integer           | `60`                  | Cooldown after an upstream `429`, clamped to `0`–`300`. Set `0` to disable cooldown blocking. See [Rate limits](#rate-limits).           |
| `extra_headers`               | object            | `{}`                  | Extra request headers (string values only). See [extra_headers](#extra_headers).                                                         |
| `is_default`                  | boolean           | `false`               | Marks the default provider. Exactly one enabled provider is selected as default.                                                         |
| `enabled`                     | boolean           | `true`                | Set to `false` to exclude the entry.                                                                                                     |

### base_url rules

`base_url` must be an `http` or `https` URL containing only scheme, host, and
optional base path (with no embedded credentials, query string, or fragment).
Use `https` for a provider reached over a network, so that the `api_key` and the
text sent to it are encrypted.
Before use, the server:

- trims surrounding whitespace and trailing slashes;
- strips a trailing `/chat/completions` or `/models` suffix when a full endpoint
  URL is supplied.

The server appends `/chat/completions` for chat requests and `/models` for
discovery.

### Timeouts

`timeout_seconds` bounds the wait for response headers (`max(15,
timeout_seconds)` seconds) and each subsequent stream chunk read
(`timeout_seconds` seconds). Each stream also has a total duration cap of
`min(max(timeout_seconds * 3, 180), 600)` seconds. Model discovery uses the
smaller of `timeout_seconds` and `30` seconds.

The server keeps each provider's discovered model list for 5 minutes, so page
loads within that time do not query the provider again. The refresh button next
to the model selector (`GET /api/providers/:providerId/models?refresh=1`)
fetches a new list.

### Rate limits

An upstream `429` pauses requests for the affected model (and the discovery
endpoint separately) for `rate_limit_cooldown_seconds`. A positive upstream
`Retry-After` header takes precedence up to `300` seconds. An active cooldown
expires automatically and keeps its later deadline when a shorter `Retry-After`
arrives.

### extra_headers

- Keys must be valid HTTP header names and values must be single-line strings
  (values containing `\r`, `\n`, or `\0` are skipped).
- Transport headers (`host`, `content-length`, `transfer-encoding`, `connection`,
  `accept-encoding`) are ignored.
- Other headers, including `Authorization`, override the built-in request headers.

## Model entries

`models` is an array whose elements are either a string (the real upstream model
ID) or an object:

| Field              | Type             | Description                                                                                   |
| ------------------ | ---------------- | --------------------------------------------------------------------------------------------- |
| `id`               | string           | _(required)_ Real upstream model ID. Duplicates within a provider are skipped with a warning. |
| `name`             | string           | Client-facing display name (max 256 chars, printable characters only). Omit to use opaque ID. |
| `reasoning_effort` | string \| number | Top-level `reasoning_effort` request field for this model.                                    |
| `extra_body`       | object           | Provider-specific request body fields. See [extra_body](#extra_body).                         |
| `variants`         | array            | Alternative presets for the same upstream model. See [Variants](#variants).                   |
| `is_default`       | boolean          | Marks this model (or its first variant) as the provider default.                              |
| `input`            | string[]         | Input modalities: `text`, `image`, `audio`. Defaults to `["text"]`.                           |
| `output`           | string[]         | Output modalities: `text`, `image`, `audio`. Defaults to `["text"]`.                          |

Notes:

- A `name` identical to `id` is treated as unset so the model displays using its
  opaque ID.
- Duplicate display names emit a warning and remain selectable via their unique
  opaque IDs.
- When `discover_models` is `true`, entries listed in `models` appear first in
  the selector with their configured names and settings, followed by remaining
  discovered models.
- Modalities describe capabilities of the upstream model; every variant
  inherits them.
- For discovered models, `input` is inferred from upstream metadata (for
  example a `capabilities` list, architecture modality/input modalities, Ollama
  family names, or well-known model IDs). Models without usable metadata default
  to text. Configure `input` to override the inference.
- Text routes (translation, Q&A, Markdown formatting, preference extraction,
  consolidation) require `text` in both `input` and `output`; audio- or
  image-only models are rejected with `model_not_text_capable`.
- Image transcription requires `image` in a model's `input`; requests to other
  models are rejected.

### extra_body

`extra_body` merges provider-specific options (such as `{"enable_thinking": true}`
or `{"verbosity": "low"}`) into the chat completion request body. Standard
request fields (`model`, `messages`, `temperature`, `stream`, `max_tokens`,
`reasoning_effort`) and prototype keys (`__proto__`, `constructor`, `prototype`)
are reserved and ignored inside `extra_body`.

### Prompt caching

Prompts are built cache-friendly by default: the system prompt is byte-identical
for the same languages/tone/template across requests, untrusted blocks use
deterministic (HMAC, server-secret) delimiter tags, and stable context comes
before per-turn content, so a history's prompt grows by appending. Providers
with prefix/KV caching (vLLM, llama.cpp/LM Studio, Ollama, DeepSeek, OpenAI)
can reuse the shared prefix without further configuration.

Hosted providers with prompt-cache routing (OpenAI, Azure OpenAI, OpenRouter)
accept a top-level `prompt_cache_key` that routes a conversation's requests to
the same cache shard. For text endpoints, this client sends one by default
(image transcription has no conversation history to key on, so it sends none).
There is no automatic retry without it: if a provider rejects unknown request
fields (older implementations may not know this comparatively new field), opt
that provider out explicitly — together with `include_usage` below if needed:

```json
{
  "id": "strict-example",
  "prompt_cache_key": false,
  "include_usage": false
}
```

The key is derived on the backend as an HMAC of the client identity plus the
history's stable prompt-prefix identity. For Q&A that identity is the source
text, translation, languages, tone, and UI language; extraction adds whether
glossary extraction is enabled, and formatting uses the template and UI
language in place of tone. The key is stable across a history's turns, differs
between histories, is at most 64 characters, and never contains the raw client
history ID or source text. Set `MODEL_ID_SECRET` when running multiple
replicas (as recommended for opaque model IDs) so the derived tags and keys
are identical across replicas.

Cache-hit counts are only as available as the provider's usage reporting. When
a provider returns `usage`, cached prompt tokens are aggregated in
`/api/metrics` as `tokens.reported.cached_prompt` (and per provider as
`reported_cached_prompt`) so hit rates can be verified. Providers that gate
streaming usage behind `stream_options.include_usage` (OpenAI and many
OpenAI-compatible gateways do) return no usage unless it is requested, so
this client sends it by default as well. It follows the same opt-out pattern
as `prompt_cache_key` (`"include_usage": false` on the provider), with
no automatic retry: a provider that rejects `stream_options` needs the
explicit opt-out, after which token counts fall back to estimates.

Even then, only providers that report a cached-token split populate the
cached counters.

Note that a provider may report cache hits without a prompt-token count; in
that case `reported_cached_prompt` can exceed `reported_prompt` in aggregates
and logs, because the denominator only counts reported prompt tokens.

## Variants

Use `variants` to define multiple presets for a single upstream model. Each
variant accepts:

| Field              | Type             | Description                                                       |
| ------------------ | ---------------- | ----------------------------------------------------------------- |
| `name`             | string           | Variant label appended as `Model Name (Label)`.                   |
| `reasoning_effort` | string \| number | Overrides the parent model value. Set `null` or `""` to clear it. |
| `extra_body`       | object           | Merged over the parent model `extra_body`.                        |
| `is_default`       | boolean          | Marks this variant as the provider default.                       |

- Variants inherit the parent model's `reasoning_effort`, `extra_body`, `input`,
  and `output`.
- When `name` is omitted, the label defaults to `reasoning_effort` or `#<index>`.
- When multiple models or variants set `is_default: true`, the first match in
  configuration order wins (see
  [Defaults and selection order](#defaults-and-selection-order)).

## Defaults and selection order

Two independent defaults exist:

1. **Default provider** (`is_default` on a provider entry). When omitted, the
   first enabled provider becomes the default. Exactly one enabled provider is
   marked default after parsing.
2. **Default model** (`is_default` on a model or variant). Models are scanned in
   configuration order, and the first model with a default marker wins:
   1. within that model, the first variant marked `is_default`;
   2. otherwise, if the model itself is marked `is_default`, its first variant
      (or the model itself when it has no variants);
   3. otherwise, the first configured model or variant.

When `models` is empty and `discover_models` is `true`, `default_model` is empty
and the client selects the first discovered model.

## Request settings and precedence

Effective temperature and token limits per request kind:

| Request kind        | Temperature                          | Token cap                     |
| ------------------- | ------------------------------------ | ----------------------------- |
| Translation         | `temperature`                        | `max_tokens`                  |
| Q&A                 | `temperature` clamped to `0.2`–`0.8` | `qa_max_tokens ?? max_tokens` |
| Markdown formatting | `temperature` clamped to `0.1`–`0.5` | `max_tokens`                  |

`reasoning_effort` and `extra_body` apply to the selected model or variant.
Leaving `max_tokens` and `qa_max_tokens` unset is recommended for reasoning
models so thinking tokens have room before the final answer.

## Validation and warnings

Configuration issues are reported through structured logs
(`providers.config_warning` / `providers.config_error`), or `console.warn` /
`console.error` when no logger is configured:

- The top-level JSON value must be an array.
- Entries missing `id`, `name`, or a valid `base_url` are skipped.
- Duplicate provider IDs and duplicate model IDs within a provider are skipped
  after the first occurrence.
- Boolean flags (`enabled`, `discover_models`, `prompt_cache_key`, and
  `include_usage` on providers, plus `is_default` on providers, models, and
  variants) require literal JSON `true` or `false`; other non-null values emit
  a warning and use the default (enabled for `prompt_cache_key`/`include_usage`).
- Numeric fields accept JSON numbers or numeric strings; invalid or empty values
  use the default. `temperature` preserves decimals and is clamped to `0.0`–`2.0`.
  Integer fields (`max_tokens`, `qa_max_tokens`, `timeout_seconds`,
  `rate_limit_cooldown_seconds`) truncate decimals, clamping `timeout_seconds`
  to `5`–`600` and `rate_limit_cooldown_seconds` to `0`–`300`. `max_tokens` and
  `qa_max_tokens` must be greater than `0`; otherwise they remain unset.

## Opaque model IDs

Upstream model IDs remain on the backend. Clients receive opaque IDs of the form
`m_` followed by 16 hex characters, derived with HMAC-SHA256 from:

- `MODEL_ID_SECRET` (or a random per-process secret when unset),
- the provider `id`,
- the real model ID,
- the variant identity (for variants).

Set `MODEL_ID_SECRET` to keep opaque IDs stable across restarts and shared across
replicas. Clients send opaque IDs in API requests, and the server resolves them
to real upstream IDs. Configured variants take precedence over discovered models
with the same real ID.

## Examples

### Minimal local provider with discovery

```json
[
  {
    "id": "lm-studio",
    "name": "LM Studio (Local)",
    "base_url": "http://localhost:1234/v1",
    "models": [],
    "discover_models": true,
    "is_default": true
  }
]
```

### Curated model list with a default

```json
[
  {
    "id": "private-llm",
    "name": "Private LLM Server",
    "base_url": "https://llm.example.com/v1",
    "api_key": "REPLACE_WITH_YOUR_API_KEY",
    "models": [
      {
        "id": "qwen4-35b-a3b",
        "name": "Small",
        "variants": [
          {
            "name": "Fast",
            "reasoning_effort": "off",
            "extra_body": { "enable_thinking": false },
            "is_default": true
          },
          { "name": "Deep", "reasoning_effort": "xhigh" }
        ]
      },
      {
        "id": "qwen3.8-flash-next",
        "name": "Medium",
        "variants": [
          { "name": "Fast", "extra_body": { "enable_thinking": false } },
          { "name": "Deep", "reasoning_effort": "xhigh" }
        ]
      },
      {
        "id": "deepseek-v4.1-flash-1017",
        "name": "Large",
        "variants": [
          {
            "name": "Fast",
            "reasoning_effort": "none",
            "extra_body": { "enable_thinking": false }
          },
          { "name": "Deep", "reasoning_effort": "max" }
        ]
      }
    ],
    "discover_models": false,
    "is_default": true
  }
]
```

### Reasoning variants with provider-specific body fields

```json
[
  {
    "id": "reasoning-provider",
    "name": "Reasoning Provider",
    "base_url": "https://llm.example.com/v1",
    "api_key": "REPLACE_WITH_YOUR_API_KEY",
    "models": [
      {
        "id": "reasoner-a",
        "name": "Reasoner",
        "variants": [
          { "name": "Fast", "reasoning_effort": "low", "is_default": true },
          { "name": "Deep", "reasoning_effort": "high" }
        ]
      },
      {
        "id": "qwen3-32b",
        "name": "Standard",
        "extra_body": { "enable_thinking": true }
      }
    ],
    "discover_models": false,
    "is_default": true
  }
]
```

### Full annotated entry

Every field with its default value:

```json
{
  "id": "example",
  "name": "Example Provider",
  "description": "Optional tooltip",
  "base_url": "https://llm.example.com/v1",
  "api_key": "",
  "models": [],
  "discover_models": true,
  "temperature": 0.3,
  "max_tokens": null,
  "qa_max_tokens": null,
  "timeout_seconds": 120,
  "rate_limit_cooldown_seconds": 60,
  "extra_headers": {},
  "is_default": true,
  "enabled": true
}
```
