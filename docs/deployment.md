# Deployment Guide

This guide covers production deployment options for **TsuteFumi**: direct Node.js execution, `systemd` service management, container deployment with Docker or Podman, and HTTPS reverse proxy configuration.

## Overview

In production, a single **Node.js 26+** process serves both:

- Compiled frontend static assets (`dist/client/`) at `/` (`Cache-Control: public, max-age=31536000, immutable` for `/assets/*`, `no-cache` for `index.html`, weak `ETag`/`304 Not Modified`, and on-the-fly `gzip` compression for compressible assets)
- Backend API routes at `/api/*` on the same hostname and port (`PORT`, default `8000`)

`npm run build` bundles both the frontend (`dist/client/`) and backend (`dist/server/index.mjs`). Production runtimes require only Node.js 26+, `dist/`, and provider configuration (`providers.json` or `LLM_PROVIDERS_JSON`).

## Prerequisites

- **Provider Configuration**: Create `providers.json` from `providers.example.json` (or prepare `LLM_PROVIDERS_JSON`). See [Backend Provider Configuration](../README.md#backend-provider-configuration), the full [Provider Configuration Reference](./providers.md), and [Environment Variables](../README.md#environment-variables) in `README.md`.
- **Runtime**: Node.js 26+ for direct deployment, or Docker with Compose 2.24+ / Podman with podman-compose 1.2+ for container deployment.

> Run the commands below from the repository root so the relative `providers.example.json`, `dist/`, and `config/` paths resolve correctly.

## Option 1: Direct Deployment (Node.js)

Build the production bundles and start the server:

```bash
npm ci
npm run build
cp providers.example.json providers.json # edit with your LLM endpoints
PORT=8000 npm start
```

To deploy to a separate host, copy `dist/` and `providers.json` and run:

```bash
node dist/server/index.mjs
```

Open `http://<server-host>:8000` (the API is available at `http://<server-host>:8000/api/*`).

### Running with `systemd`

Create a dedicated non-privileged system user (e.g. `sudo useradd --system --home-dir /opt/tsutefumi --shell /usr/sbin/nologin tsutefumi`), restrict `providers.json` permissions (`chmod 640`, owned by `root:tsutefumi`), bind `HOST=127.0.0.1` behind your reverse proxy, and configure `ALLOWED_HOSTS` and `TRUST_PROXY=true`:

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

The multi-stage `Dockerfile` builds on `node:26-slim` (pinned by image digest), packages the compiled client bundle and server entrypoint into the runtime image as the non-root `node` user, and defines a `HEALTHCHECK` against `/api/health`. `compose.yml` references the prebuilt GitHub Container Registry image (`ghcr.io/orrisroot/tsutefumi:latest` by default) and runs the container with `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`, `init: true`, memory and PID limits, and loopback port binding (`127.0.0.1:8000`).

### Prebuilt Container Images (GHCR)

Multi-architecture images (`linux/amd64` and `linux/arm64`) are published automatically to **GitHub Container Registry** (`ghcr.io/orrisroot/tsutefumi`) via [`.github/workflows/container-release.yml`](../.github/workflows/container-release.yml) whenever a SemVer release tag (`v*.*.*`) is pushed:

| Tag pattern               | Example                              | Behavior                                                                                               |
| ------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `latest`                  | `ghcr.io/orrisroot/tsutefumi:latest` | Latest stable release, or a newer build of `main` after a security update (not updated by prereleases) |
| `<major>.<minor>.<patch>` | `ghcr.io/orrisroot/tsutefumi:0.7.0`  | Exact release version (including prereleases such as `1.0.0-rc.1`)                                     |
| `<major>.<minor>`         | `ghcr.io/orrisroot/tsutefumi:0.3`    | Latest patch within a minor release line (stable releases only)                                        |
| `<major>`                 | `ghcr.io/orrisroot/tsutefumi:1`      | Latest minor within a stable major release line (`>= 1.0.0` only)                                      |

1. Place `providers.json` inside a dedicated `./config/` directory so mounting `./config:/app/config:ro` preserves hot-reloading across atomic editor saves:

```bash
mkdir -p config
cp providers.example.json config/providers.json # edit with your LLM endpoints
chmod 640 config/providers.json
```

To reach an LLM server running on the host machine from inside the container, uncomment `extra_hosts: ["host.docker.internal:host-gateway"]` in `compose.yml` and use `http://host.docker.internal:1234/v1` in `config/providers.json`.

Copy `.env.example` to `.env` and set what your deployment needs, such as `ALLOWED_HOSTS` and `MODEL_ID_SECRET`. `compose.yml` passes `.env` to the container; `HOST`, `PORT`, and `LLM_PROVIDERS_FILE` inside the container stay as `compose.yml` sets them.

```bash
cp .env.example .env
```

2. Start the prebuilt multi-architecture image with Compose (downloads from GHCR automatically without cloning the source tree):

```bash
docker compose up -d
# or with Podman:
podman compose up -d
```

To upgrade to a newer published image later, run `docker compose pull && docker compose up -d` (or `podman compose pull && podman compose up -d`). To pin a specific release version (or use a custom registry mirror), set `TSUTEFUMI_IMAGE` in `.env` or on the command line:

```bash
TSUTEFUMI_IMAGE=ghcr.io/orrisroot/tsutefumi:0.7.0 docker compose up -d
```

Alternatively, run the prebuilt image directly without Compose:

```bash
docker run -d \
  --name tsutefumi \
  --restart unless-stopped \
  --init \
  --read-only \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --tmpfs /tmp:size=16m,noexec,nosuid,nodev \
  --pids-limit 128 \
  --memory 2g \
  -p 127.0.0.1:8000:8000 \
  -e LLM_PROVIDERS_FILE=/app/config/providers.json \
  -v "$(pwd)/config:/app/config:ro" \
  ghcr.io/orrisroot/tsutefumi:latest
```

To verify the signed SLSA build provenance attestation attached to a published GHCR image (using the GitHub CLI):

```bash
gh attestation verify oci://ghcr.io/orrisroot/tsutefumi:latest -R orrisroot/tsutefumi
```

### Building Locally from Source

To build a container image locally from your working tree instead of using GHCR:

```bash
docker build -t tsutefumi:local .
TSUTEFUMI_IMAGE=tsutefumi:local docker compose up -d
# or with Podman:
podman build -t tsutefumi:local .
TSUTEFUMI_IMAGE=tsutefumi:local podman compose up -d
```

### Automated Container Releases (CI/CD)

[`.github/workflows/container-release.yml`](../.github/workflows/container-release.yml) automates verification and multi-architecture publishing:

- **On tagged releases (`v*.*.*`)**: Verifies that the tag is valid SemVer and matches `package.json` `"version"`, runs Biome checks, TypeScript typecheck, and Vitest tests, builds and smoke-tests the hardened container image (`read_only`, `cap_drop: ALL`, non-root `node` user, `/api/health`, `/`, `/api/providers`), publishes the multi-architecture (`linux/amd64`, `linux/arm64`) image to `ghcr.io/<owner>/<repo>`, attaches GitHub Artifact Attestations on public repositories, and verifies both architectures in the published manifest.
- **On pull requests & manual dispatch (`workflow_dispatch`)**: Runs code verification, the hardened container smoke test, and a multi-architecture dry-run build without pushing. Passing `push=true` to `workflow_dispatch` on a SemVer tag explicitly publishes that tag to GHCR.
- **Security Updates to Published Images**: When a security-only change lands on `main` — a `Dockerfile` change that only updates base-image digests (the image tags stay the same), or an npm change limited to `package.json`/`package-lock.json` whose direct dependency ranges move at most at patch level (which is what Renovate's automerge produces) — the workflow rebuilds the multi-architecture image (after the same verification and smoke test) and republishes only `latest`. That image is built from `main`, so it can also contain changes that are not released yet. Version tags (`<major>.<minor>.<patch>`, `<major>.<minor>`, and `<major>`) only move with a release: pull `latest` (the `compose.yml` default) to receive base-image and dependency security patches between releases, or pin a version tag to run released code only and receive them with the next release. Tag changes, non-digest `Dockerfile` edits, and minor/major dependency bumps ship with the next release instead.
- **Package Cleanup**: GHCR does not garbage-collect old images automatically, so a monthly [`container-cleanup.yml`](../.github/workflows/container-cleanup.yml) workflow deletes package versions older than 30 days that are neither tagged nor referenced by a tagged multi-architecture index (superseded digests of moved tags, their unreferenced child manifests, and their attestations), while exact release tags, the child manifests they reference, and attestations for kept digests are always preserved. Dispatch it manually with `dry_run` to preview the candidates in the run summary before anything is deleted.
- **Pinned dependencies**: Every action is pinned to a full commit SHA (with its version in a comment), `actions/checkout` does not keep the token in the checkout (`persist-credentials: false`), and the `Dockerfile` base image is pinned by digest, so a moved tag cannot change what runs. [`renovate.json`](../renovate.json) drives the Mend Renovate GitHub App, which opens pull requests as updates are detected (tracked in the Dependency Dashboard issue) for the `Dockerfile` base image, the pinned actions, and the npm dependencies; the published app image referenced by `compose.yml` stays out of scope by design. Same-tag base-image digest updates (for example a new `node:26-slim` patch) and npm patch updates automerge once the required `Verify code & release metadata` and `Build & smoke-test container` checks pass on `main` — branch protection requires those checks, repository auto-merge is enabled, and merged head branches are deleted automatically — while tag changes (for example a `node` major upgrade), minor/major npm updates, the initial pinning of the Dockerfile syntax image, and action updates remain manual merges so a human reviews them first. npm updates additionally wait at least seven days after release (`minimumReleaseAge`) to avoid freshly published malicious or soon-to-be-yanked releases, and lockfile-only updates are disabled because that check cannot apply to them. Vulnerability fixes are raised from GitHub vulnerability alerts with a `security` label, without the wait.
- **Release age in npm**: [`.npmrc`](../.npmrc) sets `min-release-age=7` (npm 11.10 or later), so npm itself refuses versions younger than seven days whenever it resolves dependencies, indirect ones included. `npm ci` installs what `package-lock.json` lists without checking the age. To take an urgent security fix earlier, review the release and run `npm install <package>@<version> --min-release-age=0`, then commit both `package.json` and `package-lock.json`; a Renovate pull request for such a fix cannot update the lockfile until the version is old enough.

Container configuration notes:

- **Memory Limit**: The 2 GB limit covers the default `MAX_CONCURRENT_STREAMS=10` even when 10 image and 10 audio uploads of the largest size arrive together, which peaks at about 1.5 GB. Raise it along with `MAX_CONCURRENT_STREAMS`; on a smaller host, lower both.
- **Bind Address & Port**: By default `compose.yml` binds `127.0.0.1:${PORT:-8000}:8000` so the service listens on loopback only (Docker bypasses host UFW rules when binding `0.0.0.0`). Set `PORT=8080` or `BIND_HOST=0.0.0.0` in `.env`, the latter only on a trusted private network.
- **Allowed Host Headers**: Without `ALLOWED_HOSTS`, only `localhost`, `127.0.0.1`, and `[::1]` are accepted as the `Host` header (DNS rebinding defense), whatever the bind address. When clients reach the service by another name, such as a LAN address with `BIND_HOST=0.0.0.0` or a reverse proxy host name, set `ALLOWED_HOSTS` to those names; other requests get `403 Host header is not allowed`.
- **SELinux Hosts (Podman)**: Append `,Z` to the read-only directory mount in `compose.yml`:
  `./config:/app/config:ro,Z`.
- **Provider Secrets**: Prefer mounting `./config/providers.json` (or Docker/Podman secrets referenced by `LLM_PROVIDERS_FILE`) over `LLM_PROVIDERS_JSON` so API keys stay out of container environment metadata (`docker inspect` / `/proc`).
- **Reverse Proxy**: Set `TRUST_PROXY=true`, `TRUSTED_PROXY_IPS`, and `ALLOWED_HOSTS` in `.env` when serving behind Caddy, Nginx, or Apache. Set `TRUSTED_PROXY_IPS` to the proxy's address as the container sees it; for a proxy on the host, that is the gateway of the Compose network (`docker network inspect <project>_default`). Only loopback peers are trusted when it is unset.

## HTTPS Reverse Proxy

Because `/api/translate/stream`, `/api/qa/stream`, and `/api/format/stream` use Server-Sent Events (SSE), disable proxy response buffering and set an upstream read timeout of `600s` so streamed tokens flush immediately. A client that stops reading a stream for 30 seconds is disconnected so it cannot hold a concurrency slot. Live voice input uses a WebSocket at `/api/audio/realtime`, so reverse proxies must forward HTTP `Upgrade`/`Connection: upgrade` headers (and WebSocket frames) to the backend; the server sends a heartbeat every 15 seconds, which keeps the connection open through proxy idle timeouts; the examples below include the required Nginx and Apache settings (Caddy handles WebSockets automatically). When running behind a trusted reverse proxy, set `TRUST_PROXY=true`, set `TRUSTED_PROXY_IPS` unless the proxy connects from loopback, preserve the incoming `Host` header, and set `TRUST_PROXY_HOPS` if multiple trusted proxies sit in front of TsuteFumi.

> **Access Control & Trusted Auth Header Integration:** TsuteFumi delegates user authentication to your reverse proxy or network layer (such as Basic Auth, OAuth2 Proxy, Authelia, Tailscale, or Cloudflare Access). When your authenticating proxy injects a verified identity header (such as `X-Forwarded-User` or `Cf-Access-Authenticated-User-Email`), configure `TRUST_PROXY=true`, `TRUSTED_PROXY_IPS`, and `TRUSTED_AUTH_USER_HEADER=<header>`. `/api/*` then answers `401` to requests without the header (set `TRUSTED_AUTH_REQUIRED=false` to make authentication optional), and rate and concurrency limits apply per hashed user identity. Set `TRUSTED_PROXY_IPS` to the authenticating proxy's address: without it, only loopback peers are trusted, so a proxy on a container or LAN network is ignored. Configure the proxy to overwrite or strip the identity header on every request so clients cannot supply their own.

### Caddy

```caddyfile
translate.example.com {
    header Strict-Transport-Security "max-age=31536000; includeSubDomains"
    reverse_proxy 127.0.0.1:8000
}
```

### Nginx

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl http2;
    server_name translate.example.com;

    ssl_certificate     /etc/ssl/certs/translate.example.com.crt;
    ssl_certificate_key /etc/ssl/private/translate.example.com.key;

    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # Image and recorded-audio uploads (Nginx allows only 1 MB by default)
        client_max_body_size 24m;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 600s;
    }
}
```

### Apache HTTP Server (`httpd`)

Enable `mod_proxy`, `mod_proxy_http`, `mod_proxy_wstunnel`, `mod_headers`, `mod_rewrite`, `mod_ssl`, and `mod_setenvif`. Use `flushpackets=on`, disable gzip compression on the SSE stream routes so chunks forward immediately, and forward WebSocket upgrades for live audio transcription:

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

    RewriteEngine On
    RewriteCond %{HTTP:Upgrade} =websocket [NC]
    RewriteCond %{HTTP:Connection} upgrade [NC]
    RewriteRule ^/(.*)$ ws://127.0.0.1:8000/$1 [P,L]

    ProxyPass / http://127.0.0.1:8000/ flushpackets=on timeout=600
    ProxyPassReverse / http://127.0.0.1:8000/
</VirtualHost>
```

### Subdirectory Deployment (e.g. `/translate`)

The production frontend emits relative asset and API URLs, so **a single build or container image serves at `/` or any subdirectory as-is**. Both reverse-proxy styles are supported:

- **Prefix-preserving proxy (recommended)**: Set `BASE_PATH=/translate` (and `TRUST_PROXY=true`) on TsuteFumi, and forward `/translate` untouched. TsuteFumi redirects `/translate` → `/translate/` (`308`), injects `<base href="/translate/" />`, and mounts the API at `/translate/api/*`.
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
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

location = /translate {
    return 301 /translate/;
}

location /translate/ {
    proxy_pass http://127.0.0.1:8000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 24m;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 600s;
}
```

> To use a prefix-stripping Nginx proxy with `BASE_PATH` unset, change `proxy_pass http://127.0.0.1:8000;` to `proxy_pass http://127.0.0.1:8000/;` (with a trailing slash).

#### Apache HTTP Server (Subdirectory)

With `BASE_PATH=/translate` (prefix-preserving):

```apache
ProxyPreserveHost On
RequestHeader set X-Forwarded-Proto "https"

SetEnvIf Request_URI "^/translate/api/(translate|qa|format)/stream" no-gzip=1

RedirectMatch 301 ^/translate$ /translate/
RewriteEngine On
RewriteCond %{HTTP:Upgrade} =websocket [NC]
RewriteCond %{HTTP:Connection} upgrade [NC]
RewriteRule ^/translate/(.*)$ ws://127.0.0.1:8000/translate/$1 [P,L]
ProxyPass /translate/ http://127.0.0.1:8000/translate/ flushpackets=on timeout=600
ProxyPassReverse /translate/ http://127.0.0.1:8000/translate/
```

> To use a prefix-stripping Apache proxy with `BASE_PATH` unset, point `ProxyPass /translate/` and `ProxyPassReverse /translate/` to `http://127.0.0.1:8000/`.

## Verification & Operations

- **Health Check**: Verify the running server with `curl http://127.0.0.1:8000/api/health` (expected response: `{"status":"ok"}`).
- **Structured Logging**: The server writes NDJSON logs to stdout/stderr by default (`LOG_FORMAT=json`, `LOG_LEVEL=info`), recording request latency, TTFT, provider status, and token counts while redacting secrets and omitting user text. Use `LOG_FORMAT=pretty` for human-readable terminal logs.
- **Metrics Endpoint**: Set `METRICS_ENABLED=true` and `METRICS_AUTH_TOKEN=<secret>` to enable `GET /api/metrics` for JSON snapshots or `GET /api/metrics?format=prometheus` for Prometheus scraping, with `Authorization: Bearer <secret>`. Without a token the endpoint stays disabled.
- **Hot-Reloading Providers**: Edits to `providers.json` (or `LLM_PROVIDERS_FILE`) reload automatically on the running server.
- **Site Branding**: Place `branding.json` and its images next to `providers.json` to change the title, tagline, logo, accent color, and background. See [Site Branding](./branding.md).
- **Rate & Stream Limits**: Tune `RATE_LIMIT_WINDOW_SECONDS`, `RATE_LIMIT_MAX_REQUESTS`, `MAX_CONCURRENT_STREAMS`, and `MAX_CONCURRENT_STREAMS_PER_IP` as documented in [README.md](../README.md#environment-variables). Voice input and read-aloud count against their own allowance of the same size; read-aloud uses two requests at a time (the part being read and the next one), so raise the per-IP limit when many users share one address.
