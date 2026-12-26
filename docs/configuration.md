# Environment Variables

LLM providers and speech services are configured in `providers.json` ([Provider Configuration Reference](./providers.md)), and the look of the site in `branding.json` ([Site Branding](./branding.md)). Everything else is set with environment variables.

Copy `.env.example` to `.env` if needed. The server loads `.env` at startup when present, and `compose.yml` passes it to the container.

| Variable                        | Default                    | Description                                                                                                        |
| ------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `HOST`                          | `127.0.0.1`                | Bind address for the HTTP server (container image sets `0.0.0.0` internally while `compose.yml` binds `127.0.0.1`) |
| `PORT`                          | `8000`                     | Listen port for `/` and `/api/*`                                                                                   |
| `BASE_PATH`                     | _(empty)_                  | Optional URL subpath prefix (e.g. `/translate`) when a reverse proxy preserves the prefix                          |
| `ALLOWED_HOSTS`                 | _(loopback names)_         | Comma-separated allowed `Host` headers for DNS rebinding defense (`*` disables; loopback `/api/health` is exempt)  |
| `LLM_PROVIDERS_FILE`            | `./providers.json`         | Path to the JSON provider configuration file (hot-reloaded on change)                                              |
| `LLM_PROVIDERS_JSON`            | _(empty)_                  | Inline JSON taking precedence over `LLM_PROVIDERS_FILE` (cached; prefer mounted files or secrets in prod)          |
| `BRANDING_FILE`                 | _(next to providers file)_ | Path to the optional site branding file, `branding.json` by default (hot-reloaded on change)                       |
| `MODEL_ID_SECRET`               | _(random per process)_     | Optional HMAC secret for stable opaque model IDs (`m_...`) across server restarts and multiple replicas            |
| `STATIC_DIR`                    | `./dist/client`            | Path to the compiled frontend static assets directory                                                              |
| `CORS_ALLOWED_ORIGINS`          | _(empty)_                  | Comma-separated allowed origins for `/api/*` when serving the frontend from a different origin                     |
| `CORS_ALLOW_ALL_ORIGINS`        | `false`                    | Set `true` to allow all CORS origins on `/api/*`                                                                   |
| `TRUST_PROXY`                   | `false`                    | Set `true` behind a trusted reverse proxy so client IP detection reads `X-Forwarded-For` / `X-Real-IP`             |
| `TRUST_PROXY_HOPS`              | `1`                        | Number of trusted reverse proxies in front of TsuteFumi (selects rightmost untrusted `X-Forwarded-For` IP)         |
| `TRUSTED_PROXY_IPS`             | _(loopback)_               | Proxy IPs/CIDRs whose `X-Forwarded-*` and identity headers are believed when `TRUST_PROXY=true`                    |
| `TRUSTED_AUTH_USER_HEADER`      | _(empty)_                  | Identity header set by an authenticating proxy (e.g. `X-Forwarded-User`)                                           |
| `TRUSTED_AUTH_REQUIRED`         | _(auto)_                   | `401` for `/api/*` without the identity header; `true` when `TRUSTED_AUTH_USER_HEADER` is set                      |
| `RATE_LIMIT_WINDOW_SECONDS`     | `60`                       | Sliding window duration in seconds for API rate limiting (IPv6 clients are bucketed by `/64` prefix)               |
| `RATE_LIMIT_MAX_REQUESTS`       | `60`                       | Maximum rate-limited `/api/*` requests per client key per window (`0` disables)                                    |
| `MAX_CONCURRENT_STREAMS`        | `10`                       | Maximum active SSE streams across all clients; speech and uploads have the same limit separately (`0` disables)    |
| `MAX_CONCURRENT_STREAMS_PER_IP` | `3`                        | Maximum active SSE streams per client key; speech and uploads have the same limit separately (`0` disables)        |
| `LOG_LEVEL`                     | `info`                     | Structured log verbosity (`debug`, `info`, `warn`, `error`, `silent`)                                              |
| `LOG_FORMAT`                    | `json`                     | Structured log output format (`json` NDJSON or human-readable `pretty`)                                            |
| `METRICS_ENABLED`               | `false`                    | Set `true` to enable `GET /api/metrics` (JSON and Prometheus); requires `METRICS_AUTH_TOKEN`                       |
| `METRICS_AUTH_TOKEN`            | _(empty)_                  | Bearer token for `GET /api/metrics`; the endpoint stays disabled without it                                        |
| `VITE_BACKEND_ORIGIN`           | `http://127.0.0.1:${PORT}` | Development-only Vite proxy target for `/api/*`                                                                    |
