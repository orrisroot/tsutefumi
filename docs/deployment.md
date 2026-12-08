# Deployment Guide

This guide covers production deployment options for **TsuteFumi**, including direct Node.js execution, `systemd` service management, container deployment with Docker or Podman, and HTTPS reverse proxy configuration.

## Overview

In production, a single **Node.js 26+** process serves both:

- Compiled frontend static assets (`dist/client/`) at `/` (`Cache-Control: public, max-age=31536000, immutable` for `/assets/*`, `no-cache` for `index.html`, weak `ETag`/`304 Not Modified`, and on-the-fly `gzip` compression for compressible assets)
- Backend API routes at `/api/*` on the same hostname and port (`PORT`, default `8000`)

Because `npm run build` bundles both the frontend (`dist/client/`) and the Hono backend (`dist/server/index.mjs`), production runtimes require only `dist/` and provider configuration (`providers.json` or `LLM_PROVIDERS_JSON`)—no `node_modules` and no database.

## Prerequisites

- **Provider Configuration**: Create `providers.json` from `providers.example.json` (or prepare `LLM_PROVIDERS_JSON`). See [Backend Provider Configuration](../README.md#backend-provider-configuration), the full [Provider Configuration Reference](./providers.md), and [Environment Variables](../README.md#environment-variables) in `README.md` for all available options.
- **Runtime**: Node.js 26+ for direct deployment, or Docker / Podman with Compose for container deployment.

> Run the commands below from the repository root so the relative `providers.example.json`, `dist/`, and `config/` paths resolve correctly.

## Option 1: Direct Deployment (Node.js)

Build the production bundles and start the server:

```bash
npm ci
npm run build
cp providers.example.json providers.json # edit with your LLM endpoints
PORT=8000 npm start
```

To deploy to a separate host without installing dependencies on the target machine, copy only `dist/` and `providers.json`, then run:

```bash
node dist/server/index.mjs
```

Open `http://<server-host>:8000` (the API is available at `http://<server-host>:8000/api/*`).

### Running with `systemd`

Create a dedicated non-privileged system user (e.g. `sudo useradd --system --home-dir /opt/tsutefumi --shell /usr/sbin/nologin tsutefumi`), restrict `providers.json` permissions (`chmod 640` / owned by `root:tsutefumi`), bind `HOST=127.0.0.1` behind your reverse proxy, and configure `ALLOWED_HOSTS` and `TRUST_PROXY=true`:

```ini
[Unit]
Description=TsuteFumi Translation Server
After=network.target

[Service]
Type=simple
User=tsutefumi
Group=tsutefumi
WorkingDirectory=/opt/tsutefumi
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=8000
Environment=ALLOWED_HOSTS=translate.example.com
Environment=TRUST_PROXY=true
Environment=TRUSTED_PROXY_IPS=127.0.0.1/8,::1/128
Environment=LLM_PROVIDERS_FILE=/opt/tsutefumi/providers.json
ExecStart=/usr/bin/node /opt/tsutefumi/dist/server/index.mjs
Restart=on-failure

# Service sandboxing
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadOnlyPaths=/opt/tsutefumi
RestrictAddressFamilies=AF_INET AF_INET6
LockPersonality=true

[Install]
WantedBy=multi-user.target
```

Reload and enable the unit:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now tsutefumi
```

## Option 2: Container Deployment (Docker / Podman)

The multi-stage `Dockerfile` builds on `node:26-slim`, copies only the production client bundle and server entrypoint (without `node_modules` or sourcemaps) into the runtime image, runs as the non-root `node` user, and defines a built-in `HEALTHCHECK` against `/api/health`. `compose.yml` further hardens the container with `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`, `init: true`, resource limits, and loopback-only port binding (`127.0.0.1:8000`).

1. Place `providers.json` inside a dedicated `./config/` directory so mounting `./config:/app/config:ro` preserves hot-reloading across atomic editor saves:

```bash
mkdir -p config
cp providers.example.json config/providers.json # edit with your LLM endpoints
chmod 640 config/providers.json
```

To reach an LLM server running on the host machine from inside the container, uncomment `extra_hosts: ["host.docker.internal:host-gateway"]` in `compose.yml` and use `http://host.docker.internal:1234/v1` in `config/providers.json`.
2. Build and start the container:

```bash
docker compose up -d --build
# or with Podman:
podman compose up -d --build
```

Container configuration notes:

- **Bind Address & Port**: By default `compose.yml` binds `127.0.0.1:${PORT:-8000}:8000` so the unauthenticated service is not exposed directly on your LAN (note Docker bypasses host UFW rules when binding `0.0.0.0`). Override with `PORT=8080` or `BIND_HOST=0.0.0.0` only on a trusted private network.
- **SELinux Hosts (Podman)**: Append `,Z` to the read-only directory mount in `compose.yml`:
  `./config:/app/config:ro,Z`.
- **Provider Secrets**: Prefer mounting `./config/providers.json` (or Docker/Podman secrets pointed to by `LLM_PROVIDERS_FILE`) over `LLM_PROVIDERS_JSON` so API keys are not visible in container environment metadata (`docker inspect` / `/proc`).
- **Reverse Proxy**: Uncomment `TRUST_PROXY: "true"`, `TRUSTED_PROXY_IPS`, and `ALLOWED_HOSTS` under `environment` in `compose.yml` when serving behind Caddy, Nginx, or Apache.

## HTTPS Reverse Proxy

Because `/api/translate/stream`, `/api/qa/stream`, and `/api/format/stream` use Server-Sent Events (SSE), disable proxy response buffering and set a generous upstream read timeout (`600s`) so streamed tokens flush immediately. Also set `TRUST_PROXY=true` on the TsuteFumi server when running behind a trusted reverse proxy, preserve the incoming `Host` header, and set `TRUST_PROXY_HOPS` if more than one trusted proxy sits in front of TsuteFumi.

> **Access Control & Trusted Auth Header Integration:** TsuteFumi delegates user authentication to your reverse proxy or network layer (for example Basic Auth, OAuth2 Proxy, Authelia, Tailscale, or Cloudflare Access) so unauthorized visitors cannot consume backend LLM capacity or API keys configured in `providers.json`. When your authenticating proxy injects a verified user header (such as `X-Forwarded-User` or `Cf-Access-Authenticated-User-Email`), set `TRUST_PROXY=true`, `TRUSTED_PROXY_IPS`, `TRUSTED_AUTH_USER_HEADER=<header>`, and optionally `TRUSTED_AUTH_REQUIRED=true` to reject unauthenticated API calls with `401` and scope rate/concurrency limits per hashed user identity.

### Caddy

```caddyfile
translate.example.com {
    header Strict-Transport-Security "max-age=31536000; includeSubDomains"
    reverse_proxy 127.0.0.1:8000
}
```

### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name translate.example.com;

    ssl_certificate     /etc/ssl/certs/translate.example.com.crt;
    ssl_certificate_key /etc/ssl/private/translate.example.com.key;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 600s;
    }
}
```

### Apache HTTP Server (`httpd`)

Enable `mod_proxy`, `mod_proxy_http`, `mod_headers`, `mod_ssl`, and `mod_setenvif`. Use `flushpackets=on` and disable gzip compression on the SSE stream routes so chunks forward immediately without buffering:

```apache
<VirtualHost *:443>
    ServerName translate.example.com

    SSLEngine on
    SSLCertificateFile /etc/ssl/certs/translate.example.com.crt
    SSLCertificateKeyFile /etc/ssl/private/translate.example.com.key

    ProxyPreserveHost On
    Header always set Strict-Transport-Security "max-age=31536000; includeSubDomains"
    RequestHeader set X-Forwarded-Proto "https"

    # Prevent output compression buffering on SSE streaming endpoints
    SetEnvIf Request_URI "^/api/(translate|qa|format)/stream" no-gzip=1

    ProxyPass / http://127.0.0.1:8000/ flushpackets=on timeout=600
    ProxyPassReverse / http://127.0.0.1:8000/
</VirtualHost>
```

### Subdirectory Deployment (e.g. `/translate`)

Because the production frontend emits relative asset and API URLs, **a single build or container image works at `/` or any subdirectory without rebuilding**. Both reverse-proxy styles are supported:

- **Prefix-preserving proxy (recommended)**: Set `BASE_PATH=/translate` (and `TRUST_PROXY=true`) on the TsuteFumi server, and forward `/translate` untouched. TsuteFumi redirects `/translate` → `/translate/`, injects `<base href="/translate/" />`, and mounts the API at `/translate/api/*`.
- **Prefix-stripping proxy**: Leave `BASE_PATH` unset, redirect `/translate` → `/translate/` at the proxy, and strip `/translate/` when forwarding to `127.0.0.1:8000`.

#### Caddy (Subdirectory)

With `BASE_PATH=/translate` (prefix-preserving):

```caddyfile
example.com {
    @translate path /translate /translate/*
    handle @translate {
        reverse_proxy 127.0.0.1:8000
    }
}
```

Or without `BASE_PATH` (prefix-stripping):

```caddyfile
example.com {
    redir /translate /translate/ permanent
    handle_path /translate/* {
        reverse_proxy 127.0.0.1:8000
    }
}
```

#### Nginx (Subdirectory)

With `BASE_PATH=/translate` (prefix-preserving):

```nginx
location = /translate {
    return 301 /translate/;
}

location /translate/ {
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 600s;
}
```

> To use a prefix-stripping Nginx proxy with `BASE_PATH` unset instead, change `proxy_pass http://127.0.0.1:8000;` to `proxy_pass http://127.0.0.1:8000/;` (with a trailing slash).

#### Apache HTTP Server (Subdirectory)

With `BASE_PATH=/translate` (prefix-preserving):

```apache
ProxyPreserveHost On
RequestHeader set X-Forwarded-Proto "https"

SetEnvIf Request_URI "^/translate/api/(translate|qa|format)/stream" no-gzip=1

RedirectMatch 301 ^/translate$ /translate/
ProxyPass /translate/ http://127.0.0.1:8000/translate/ flushpackets=on timeout=600
ProxyPassReverse /translate/ http://127.0.0.1:8000/translate/
```

> To use a prefix-stripping Apache proxy with `BASE_PATH` unset instead, point `ProxyPass /translate/` and `ProxyPassReverse /translate/` to `http://127.0.0.1:8000/`.

## Verification & Operations

- **Health Check**: Verify the running server with `curl http://127.0.0.1:8000/api/health` (expected response: `{"status":"ok"}`).
- **Structured Logging**: The server writes NDJSON logs to stdout/stderr by default (`LOG_FORMAT=json`, `LOG_LEVEL=info`), recording request latency, TTFT, provider status, and token counts without logging secrets or user text. Use `LOG_FORMAT=pretty` for human-readable terminal logs.
- **Metrics Endpoint**: Set `METRICS_ENABLED=true` (and optionally `METRICS_AUTH_TOKEN=<secret>`) to enable `GET /api/metrics` for JSON snapshots or `GET /api/metrics?format=prometheus` for Prometheus scraping (`Authorization: Bearer <secret>` when protected).
- **Hot-Reloading Providers**: Edits to `providers.json` (or `LLM_PROVIDERS_FILE`) reload automatically without restarting the server.
- **Rate & Stream Limits**: Tune `RATE_LIMIT_WINDOW_SECONDS`, `RATE_LIMIT_MAX_REQUESTS`, `MAX_CONCURRENT_STREAMS`, and `MAX_CONCURRENT_STREAMS_PER_IP` as documented in [README.md](../README.md#environment-variables).
