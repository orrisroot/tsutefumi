# Provider Configuration Reference

TsuteFumi talks to any OpenAI-compatible LLM server through a single backend-only
JSON configuration file. This document is the complete reference for every field,
default, and validation rule. For a quick start, see
[Backend Provider Configuration](../README.md#backend-provider-configuration) in
`README.md`.

- **Default file**: `./providers.json` (git-ignored), created from
  [`providers.example.json`](../providers.example.json).
- **Override path**: `LLM_PROVIDERS_FILE`.
- **Inline JSON**: `LLM_PROVIDERS_JSON` (takes precedence over the file).
- **Hot reload**: the file is re-read automatically when its mtime, size, or
  inode changes; invalid JSON keeps the last known good configuration.
- **Top-level shape**: a JSON array of provider objects. An object wrapper such as
  `{"providers": [...]}` is rejected.

```bash
cp providers.example.json providers.json
```

Sensitive values (`base_url`, `api_key`, `extra_headers`, and real upstream model
IDs) never leave the backend. The public `/api/providers` endpoint only exposes
display names and opaque model IDs.

## Contents

- [Provider fields](#provider-fields)
- [Model entries](#model-entries)
- [Variants](#variants)
- [Defaults and selection order](#defaults-and-selection-order)
- [Request settings and precedence](#request-settings-and-precedence)
- [Validation and warnings](#validation-and-warnings)
  - [Migrating `default`](#migrating-default)
- [Opaque model IDs](#opaque-model-ids)
- [Examples](#examples)

## Provider fields

| Field                         | Type              | Default               | Description                                                                                                             |
| ----------------------------- | ----------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `id`                          | string            | _(required)_          | Unique backend identifier used by the client (`provider_id`) and in API routes (max 128 chars). Duplicates are skipped. |
| `name`                        | string            | _(required)_          | Display name shown in the provider selector.                                                                            |
| `description`                 | string            | `""`                  | Optional tooltip text shown next to the provider selector.                                                              |
| `base_url`                    | string            | _(required)_          | OpenAI-compatible base URL. See [base_url rules](#base_url-rules).                                                      |
| `api_key`                     | string            | `""`                  | Sent as `Authorization: Bearer <api_key>` when non-empty. Empty disables the header.                                    |
| `models`                      | array             | `[]`                  | Curated model list. See [Model entries](#model-entries).                                                                |
| `discover_models`             | boolean           | `models.length === 0` | Fetch the upstream `/models` list in addition to configured models.                                                     |
| `temperature`                 | number            | `0.3`                 | Clamped to `0.0`–`2.0`. Applies to every request kind (see [request settings](#request-settings-and-precedence)).       |
| `max_tokens`                  | integer \| `null` | `null`                | Completion cap for translation and Markdown formatting. `null`/omitted leaves `max_tokens` unset upstream.              |
| `qa_max_tokens`               | integer \| `null` | `null`                | Q&A completion cap. Falls back to `max_tokens` when unset.                                                              |
| `timeout_seconds`             | integer           | `120`                 | Upstream idle timeout, clamped to `5`–`600`. See [timeouts](#timeouts).                                                 |
| `rate_limit_cooldown_seconds` | integer           | `60`                  | Cooldown after an upstream `429`, clamped to `0`–`300`. `0` disables blocking. See [rate limits](#rate-limits).         |
| `extra_headers`               | object            | `{}`                  | Extra request headers (string values only). See [extra_headers](#extra_headers).                                        |
| `is_default`                  | boolean           | `false`               | Marks the default provider. Exactly one provider is always the default.                                                 |
| `enabled`                     | boolean           | `true`                | Set to `false` to skip the entry entirely.                                                                              |

### base_url rules

`base_url` must be an `http` or `https` URL. Before use the server:

- trims surrounding whitespace and strips trailing slashes;
- strips a trailing `/chat/completions` or `/models` suffix, so pasting a full
  endpoint URL keeps working;
- rejects URLs with embedded credentials, a query string, or a fragment.

The server appends `/chat/completions` for chat requests and `/models` for
discovery.

### Timeouts

`timeout_seconds` bounds the wait for the response headers (`max(15,
timeout_seconds)` seconds) and each subsequent stream chunk read
(`timeout_seconds` seconds). In addition, each stream has a total duration cap of
`min(max(timeout_seconds * 3, 180), 600)` seconds. Model discovery uses the
smaller of `timeout_seconds` and `30` seconds.

### Rate limits

An upstream `429` blocks the affected model (and the discovery endpoint
separately) for `rate_limit_cooldown_seconds`. A positive upstream `Retry-After`
header takes precedence and is capped at `300` seconds. Cooldowns never shorten
an already active block and expire automatically.

### extra_headers

- Keys must be valid HTTP header names; values must be strings.
- Values containing `\r`, `\n`, or `\0` are dropped.
- `host`, `content-length`, `transfer-encoding`, `connection`, and
  `accept-encoding` are ignored.
- Other headers, including `Authorization`, override the built-in values.

## Model entries

`models` is an array whose elements are either a string (the real upstream model
ID) or an object:

| Field              | Type             | Description                                                                                    |
| ------------------ | ---------------- | ---------------------------------------------------------------------------------------------- |
| `id`               | string           | _(required)_ Real upstream model ID. Duplicates within a provider are skipped with a warning.  |
| `name`             | string           | Client-facing display name (max 256 chars, no control characters). Omit to show the opaque ID. |
| `reasoning_effort` | string \| number | Top-level `reasoning_effort` request field for this model.                                     |
| `extra_body`       | object           | Provider-specific request body fields. See [extra_body](#extra_body).                          |
| `variants`         | array            | Alternative presets for the same upstream model. See [Variants](#variants).                    |
| `is_default`       | boolean          | Marks this model (or its first variant) as the provider default.                               |

Notes:

- A `name` identical to the real model ID is treated as unset, so the opaque ID
  is shown instead.
- Duplicate display names produce a warning but remain usable because opaque IDs
  stay unique.
- Listing a model in `models` while `discover_models` is `true` pins it first in
  the selector and lets you customize its display name and settings; other
  discovered models are appended and de-duplicated by public ID.

### extra_body

`extra_body` is merged into the chat completion request body so provider-specific
options (for example `{"enable_thinking": true}` or `{"verbosity": "low"}`) can be
set per model. These reserved keys are silently ignored so they cannot override
the standard request:

`model`, `messages`, `temperature`, `stream`, `max_tokens`, `reasoning_effort`,
`__proto__`, `constructor`, `prototype`.

Standard fields always win over `extra_body`.

## Variants

Use `variants` to expose several presets of one upstream model without repeating
its `id`. Each variant accepts:

| Field              | Type             | Description                                                       |
| ------------------ | ---------------- | ----------------------------------------------------------------- |
| `name`             | string           | Variant label appended as `Model Name (Label)`.                   |
| `reasoning_effort` | string \| number | Overrides the parent model value. Set `null` or `""` to clear it. |
| `extra_body`       | object           | Merged over the parent model `extra_body`.                        |
| `is_default`       | boolean          | Marks this variant as the provider default.                       |

- Parent `reasoning_effort` and `extra_body` are inherited by every variant.
- When `name` is omitted the label falls back to the reasoning effort string or
  `#<index>`.
- Only the first variant or model with `is_default: true` is used, scanning
  models in configuration order (see
  [selection order](#defaults-and-selection-order)).

## Defaults and selection order

Two independent defaults exist:

1. **Default provider** (`is_default` on a provider entry). If none is marked,
   the first enabled provider becomes the default. Exactly one provider is always
   the default after parsing.
2. **Default model** (`is_default` on a model or variant). Models are scanned in
   configuration order, and the first model with any default marker wins:
   1. within that model, the first variant marked `is_default`;
   2. otherwise, if the model itself is marked `is_default`, its first variant
      (or the model itself when it has no variants);
   3. otherwise the first configured model/variant.

If `models` is empty and `discover_models` is `true`, `default_model` is empty and
the client selects the first discovered model.

## Request settings and precedence

Effective temperature and token limits per request kind:

| Request kind        | Temperature                          | Token cap                     |
| ------------------- | ------------------------------------ | ----------------------------- |
| Translation         | `temperature`                        | `max_tokens`                  |
| Q&A                 | `temperature` clamped to `0.2`–`0.8` | `qa_max_tokens ?? max_tokens` |
| Markdown formatting | `temperature` clamped to `0.1`–`0.5` | `max_tokens`                  |

`reasoning_effort` and `extra_body` apply only to the selected model or variant.
Leaving both `max_tokens` and `qa_max_tokens` unset is recommended for reasoning
models so thinking tokens are not truncated before the final answer.

## Validation and warnings

Configuration problems are reported through structured logs
(`providers.config_warning` / `providers.config_error`) or `console.warn` /
`console.error` when no logger is configured. Rules:

- Entries missing `id`, `name`, or `base_url` are skipped.
- Invalid `base_url` values are skipped.
- Duplicate provider IDs are skipped after the first occurrence.
- Duplicate model IDs within a provider are skipped.
- Boolean flags must be literal JSON `true`/`false`. Strings such as `"false"`
  are rejected with a warning and fall back to the default. This applies to
  `enabled`, `discover_models`, `is_default`, and per-model/variant `is_default`.
  `null` also falls back to the default.
- Numeric fields accept JSON numbers or numeric strings; non-numeric or empty
  values fall back to the default. `temperature` preserves fractions and is
  clamped to `0.0`–`2.0`. Integer fields (`max_tokens`, `qa_max_tokens`,
  `timeout_seconds`, `rate_limit_cooldown_seconds`) are parsed as integers
  (fractions truncated), with `timeout_seconds` clamped to `5`–`600` and
  `rate_limit_cooldown_seconds` to `0`–`300`. `max_tokens` and `qa_max_tokens`
  must be greater than `0`; otherwise the limit is treated as unset (Q&A then
  falls back to `max_tokens`).
- The removed model/variant key `default` is **ignored** with a warning; use
  `is_default` everywhere (see [Migrating `default`](#migrating-default)).
- `"providers": [...]` wrapping is not supported; the top level must be an array.

### Migrating `default`

Earlier versions accepted `"default": true` on model and variant objects. That
key is now ignored, so a configuration that relied on it silently falls back to
the first model. Rename it:

```diff
- { "name": "Fast", "reasoning_effort": "low", "default": true }
+ { "name": "Fast", "reasoning_effort": "low", "is_default": true }
```

Startup logs a `providers.config_warning` for every remaining `default` key so
stale entries are easy to find.

## Opaque model IDs

Real upstream model IDs never reach the browser. The client receives opaque IDs
of the form `m_` followed by 16 hex characters, derived with HMAC-SHA256 from:

- `MODEL_ID_SECRET` (or a random per-process secret when unset),
- the provider `id`,
- the real model ID,
- the variant identity (for variants).

IDs are stable across restarts when `MODEL_ID_SECRET` is set, which is required
for multiple replicas. Clients send these opaque IDs back; the server resolves
them to real IDs or rejects the request. Configured variants always win over
discovered models with the same real ID.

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
    "name": "Private OpenAI-Compatible Server",
    "base_url": "http://192.168.1.100:8000/v1",
    "api_key": "sk-replace-with-your-api-key",
    "models": [
      { "id": "qwen3-32b", "name": "Standard", "is_default": true },
      { "id": "gemma-3-27b-it", "name": "Fast" }
    ],
    "discover_models": false,
    "max_tokens": 4096,
    "qa_max_tokens": 2048,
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
    "base_url": "http://192.168.1.101:8000/v1",
    "api_key": "sk-replace-with-your-api-key",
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
