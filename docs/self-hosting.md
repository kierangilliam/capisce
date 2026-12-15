# Self-hosting Capisce Hub

Capisce Hub is a single Rust binary + static frontend bundle. It supports **PostgreSQL** and **SQLite**, uses the database for sessions, caching and its job queue (no Redis required), exposes `/up` for health checks, and publishes a prebuilt container image at:

```
ghcr.io/kierangilliam/capiscehub:latest
```

You do not need to copy or vendor any code into your own repository to run it.

---

## Before you deploy: GitHub OAuth App

Every user signs in with GitHub so Capisce Hub reads repositories using their own GitHub permissions.

1. Open [GitHub Developer Settings → OAuth Apps](https://github.com/settings/developers).
2. Click **New OAuth App**.
3. Set:
   - **Homepage URL**: `https://hub.example.com`
   - **Authorization callback URL**: `https://hub.example.com/auth/github/callback`
4. Copy the **Client ID** and generate a **Client Secret**.

Generate an `APP_KEY` (32 random bytes, base64-encoded with a `base64:` prefix):

```sh
echo "base64:$(openssl rand -base64 32)"
```

---

## Option 1: Laravel Cloud (Easiest)

[Laravel Cloud](https://cloud.laravel.com) is the fastest way to run Capisce Hub with managed Postgres, automatic HTTPS, and zero container configuration.

1. Create a new project in [Laravel Cloud](https://cloud.laravel.com) connected to this repository (or your fork) with the root directory set to `capiscehub`.
2. Attach a managed **PostgreSQL** database.
3. Set **Build command**:
   ```sh
   npm ci && npm run build
   ```
4. Set **Deploy command**:
   ```sh
   capiscehub migrate --force
   ```
5. Add environment variables:
   - `APP_URL=https://hub.example.com`
   - `GITHUB_CLIENT_ID=...`
   - `GITHUB_CLIENT_SECRET=...`
   - Optional for private team instances: `SELF_HOSTED=true` (or `DEFAULT_REPOSITORY=org/repo`)
6. Under the app instance's **Background processes**, add a **custom** process with the command:
   ```sh
   capiscehub queue:work --sleep 1
   ```
   Queued jobs, such as **Merge stack**, only run while a worker is up.
7. Click **Deploy**.

---

## Option 2: Dokploy (Docker + SQLite)

The container defaults to SQLite at `/data/capiscehub.sqlite`, and it runs the web server and a queue worker together, so a single container and one persistent volume are all you need.

### Using Dokploy Compose

Create a **Compose** service in Dokploy with:

```yaml
services:
  capiscehub:
    image: ghcr.io/kierangilliam/capiscehub:latest
    pull_policy: always
    restart: unless-stopped
    networks:
      - dokploy-network
    volumes:
      - capiscehub_data:/data
    environment:
      APP_URL: ${APP_URL}
      APP_KEY: ${APP_KEY}
      GITHUB_CLIENT_ID: ${GITHUB_CLIENT_ID}
      GITHUB_CLIENT_SECRET: ${GITHUB_CLIENT_SECRET}
      SELF_HOSTED: "true"
      # Optional: jump straight into your main repository on `/`
      # DEFAULT_REPOSITORY: acme/app

volumes:
  capiscehub_data:

networks:
  dokploy-network:
    external: true
```

Point your Dokploy domain (`hub.example.com`) at port `8080` with health check path `/up`.

### Putting Cloudflare Access in front (private internal instance)

To keep your instance off the public internet while keeping per-user GitHub repo permissions:

1. Proxy `hub.example.com` through Cloudflare (or expose it via a Cloudflare Tunnel to Dokploy).
2. In **Cloudflare Zero Trust → Access → Applications**, create a **Self-hosted** application for `hub.example.com` and restrict it to your team's emails / identity provider.
3. Users pass Cloudflare Access at the edge, then click **Sign in with GitHub** once inside Capisce Hub.

Capisce Hub trusts reverse-proxy headers (`X-Forwarded-Proto` / `X-Forwarded-For`), so HTTPS cookies and OAuth redirects work behind Cloudflare + Traefik automatically.

---

## Option 3: Google Cloud Run + Cloud SQL (Postgres)

The container automatically honors Cloud Run's `PORT` environment variable and runs migrations on startup.

```sh
gcloud run deploy capiscehub \
  --image ghcr.io/kierangilliam/capiscehub:latest \
  --region us-central1 \
  --no-cpu-throttling \
  --add-cloudsql-instances PROJECT:REGION:INSTANCE \
  --set-env-vars "APP_URL=https://hub.example.com,DB_CONNECTION=postgres,SELF_HOSTED=true" \
  --set-secrets "APP_KEY=capiscehub-app-key:latest,DATABASE_URL=capiscehub-database-url:latest,GITHUB_CLIENT_ID=capiscehub-gh-id:latest,GITHUB_CLIENT_SECRET=capiscehub-gh-secret:latest"
```

The container runs a queue worker next to the web server, which needs CPU between requests. `--no-cpu-throttling` keeps CPU allocated so queued jobs such as **Merge stack** keep running, or set `RUN_QUEUE_WORKER=false` and run `capiscehub queue:work --sleep 1` as a separate always-on service.

Notes for multi-instance deployments:
- Point Cloud Run's startup/liveness probe at `/up`.
- If running multiple replicas against Postgres, set `RUN_MIGRATIONS=false` on the service and run `capiscehub migrate --force` once per deploy via a Cloud Run Job.

---

## Environment Variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `APP_KEY` | Yes | — | Encryption key (`base64:...`) for sessions and stored GitHub OAuth tokens. |
| `APP_URL` | Yes | — | Public URL of your instance (e.g. `https://hub.example.com`). |
| `GITHUB_CLIENT_ID` | Yes | — | GitHub OAuth App client ID. |
| `GITHUB_CLIENT_SECRET` | Yes | — | GitHub OAuth App client secret. |
| `DB_CONNECTION` | No | `sqlite` (container) | `sqlite` or `postgres`. |
| `DATABASE_URL` | No | `sqlite:///data/capiscehub.sqlite?...` | Database connection URL (`postgres://...` or `sqlite:///...`). |
| `SELF_HOSTED` | No | `false` | When `true`, `/` redirects directly to `/repositories` instead of showing the landing page. |
| `DEFAULT_REPOSITORY` | No | — | Optional `owner/repo`. When set, `/` redirects directly to `/{owner}/{repo}`. |
| `GITHUB_PUBLIC_TOKEN` | No | — | Optional GitHub PAT used as a fallback for unauthenticated public repo reads. |
| `RUN_MIGRATIONS` | No | `true` | Runs `capiscehub migrate --force` on container startup. Set `false` for multi-replica deploys. |
| `RUN_QUEUE_WORKER` | No | `true` | Runs `capiscehub queue:work --sleep 1` alongside the server in the container. Set `false` when you run the worker as its own service. |
| `SERVER_PORT` / `PORT` | No | `8080` | HTTP listen port inside the container. |

## Connecting coding agents (MCP)

Capisce Hub serves an MCP endpoint at `/api/mcp`. Agents sign in through the browser with OAuth, so there's no token to copy. For Claude Code:

```sh
claude mcp add --transport http capisce https://<your-hub-host>/api/mcp
```

Then run `/mcp` in Claude Code and choose to authenticate. A browser opens. Sign in with GitHub if you aren't already, and approve the agent on the consent screen. Claude Code stores the token and refreshes it on its own (access tokens last an hour).

Through the MCP, an agent can render code as pseudocode (`transform_snippet`, `transform_file`), read and answer your review comments (`list_comments`, `reply_to_comment`, `resolve_comment`), and change your preferences (`get_preferences`, `set_preferences`, `pin_repository`). The `hub` skill (`/capisce:hub`) walks through all of this, self-hosting included.

Any MCP client that supports OAuth works the same way: the endpoint answers `401` with a `WWW-Authenticate` header pointing to `/.well-known/oauth-protected-resource`, and the client registers itself at `/api/oauth/register` before sending you to `/oauth/authorize`. Redirect URIs must be `https://`, or `http://` on `localhost`.
