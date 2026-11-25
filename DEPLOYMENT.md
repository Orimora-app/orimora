# Orimora – Deployment Guide

This guide covers production deployment with Docker and docker-compose.
For local development, see `README.md`.

---

## Requirements

| Dependency                           | Minimum Version |
| ------------------------------------ | --------------- |
| Docker                               | 24+             |
| Docker Compose v2                    | 2.20+           |
| Node.js (if building without Docker) | 22 LTS          |
| PostgreSQL                           | 16+             |
| Redis                                | 7+              |

---

## Quick Start (Docker Compose)

### 1. Clone and configure

```bash
git clone https://github.com/your-org/orimora.git
cd orimora
cp .env.example .env
```

Edit `.env` — at minimum fill in the required values (see section below).

### 2. Generate secrets

```bash
# SESSION_SECRET (64 hex chars = 32 bytes)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# MAGIC_LINK_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# LLM_ENCRYPTION_KEY (required even if AI is not used)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# CRON_SECRET (for scheduled maintenance jobs)
node -e "console.log(require('crypto').randomBytes(24).toString('base64'))"

# POSTGRES_PASSWORD
openssl rand -base64 32

# REDIS_PASSWORD
openssl rand -base64 32

# VAPID keys for Web Push notifications (optional — channel disabled if empty).
# Public key is exposed to browsers; private key is server-only. Rotating these
# invalidates ALL existing browser subscriptions (users have to re-enable push).
node scripts/generate-vapid-keys.mjs
```

### 3. Build and start

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

### 4. Run database migrations

**Required on first start and after every update.**

```bash
docker compose -f docker-compose.prod.yml exec app yarn db:migrate
```

### 5. Verify

```bash
# Health check
curl http://localhost:3000/api/health

# View logs
docker compose -f docker-compose.prod.yml logs -f app
```

Open `APP_URL` in your browser and complete the onboarding.

---

## Environment Variables

### Required in Production

| Variable             | Description                                                | Example                               |
| -------------------- | ---------------------------------------------------------- | ------------------------------------- |
| `APP_URL`            | Full public URL of your deployment                         | `https://orimora.example.com`         |
| `DATABASE_URL`       | PostgreSQL connection string                               | `postgresql://user:pass@host:5432/db` |
| `REDIS_URL`          | Redis connection string                                    | `redis://:password@host:6379`         |
| `SESSION_SECRET`     | 64-char hex secret for session signing                     | `node -e "console.log(...)"`          |
| `MAGIC_LINK_SECRET`  | 64-char hex secret for magic link JWTs                     | same as above                         |
| `LLM_ENCRYPTION_KEY` | 64-char hex key for AES-256-GCM encryption of LLM API keys | same as above                         |
| `POSTGRES_PASSWORD`  | Password for the `postgres` service                        | strong random string                  |
| `REDIS_PASSWORD`     | Password for the `redis` service                           | strong random string                  |

### Optional

| Variable                 | Description                                     | Default                             |
| ------------------------ | ----------------------------------------------- | ----------------------------------- |
| `PORT`                   | HTTP port the app listens on                    | `3000`                              |
| `CRON_SECRET`            | Bearer token for `POST /api/admin/cron.cleanup` | _(cron jobs disabled if empty)_     |
| `COLLAB_SECRET`          | Shared secret between app and Hocuspocus        | _(no extra auth if empty)_          |
| `COLLAB_MAX_CONNECTIONS` | Max simultaneous WebSocket connections          | `100`                               |
| `INITIAL_ADMIN_EMAIL`    | Address of the first account (see below)        | _(first account via script only)_   |
| `ALLOW_REGISTRATION`     | `true` opens self-service sign-up               | `false`                             |
| `SMTP_HOST`              | SMTP server hostname                            | _(required for sign-in, see below)_ |
| `SMTP_PORT`              | SMTP port                                       | `587`                               |
| `SMTP_USER`              | SMTP username                                   |                                     |
| `SMTP_PASSWORD`          | SMTP password                                   |                                     |
| `SMTP_FROM`              | From address for outgoing emails                | `noreply@example.com`               |
| `GOOGLE_CLIENT_ID`       | Google OAuth app ID                             | _(Google login disabled if empty)_  |
| `GOOGLE_CLIENT_SECRET`   | Google OAuth app secret                         |                                     |
| `OIDC_ISSUER`            | Generic OIDC issuer URL                         | _(OIDC login disabled if empty)_    |
| `OIDC_CLIENT_ID`         | OIDC client ID                                  |                                     |
| `OIDC_CLIENT_SECRET`     | OIDC client secret                              |                                     |
| `OIDC_SCOPE`             | Space-separated OIDC scopes                     | `openid email profile`              |
| `VAPID_PUBLIC_KEY`       | Web Push public key (RFC 8292)                  | _(Web Push disabled if empty)_      |
| `VAPID_PRIVATE_KEY`      | Web Push private key — server-only              |                                     |
| `VAPID_SUBJECT`          | `mailto:` or `https:` URL identifying operator  | _(required if VAPID keys set)_      |

> **Sign-in needs mail.** Users sign in through an emailed link, so the first sign-in requires a working SMTP server or single sign-on (Google or OIDC) configured through the environment. Without one of the two nobody can get in; the app reports this in its startup log and on the login page. If you are locked out, issue a one-time sign-in link inside the container: `docker exec -it <container> node scripts/login-link.mjs you@example.com` (valid 15 minutes, recorded in the audit log when used).

> **The first account is bound to the operator.** While no account exists, sign-in links are not mailed to arbitrary addresses. Either set `INITIAL_ADMIN_EMAIL` to the address of the first admin (then only that address gets a link, by email or from the script), or leave it empty and create the first account with the `login-link.mjs` command above. Registration is closed by default afterwards (`ALLOW_REGISTRATION=false`); further people join by invitation.

> **Lost second factor.** If an account lost its authenticator app and its backup codes and no admin can reset it in the app (the team owner, or the only admin), reset it inside the container: `docker exec -it <container> node scripts/reset-mfa.mjs you@example.com`. Passkeys are kept; the reset is recorded in the audit log and shown to the account.

---

## Progressive Web App & Web Push

Orimora is installable as a PWA out of the box — no extra configuration
required. Browsers (Chrome, Edge, Firefox on Desktop / Android, Safari on
iOS 16.4+) detect the manifest at `/manifest.webmanifest` and offer
"Install" automatically. The Service Worker (`/service-worker.js`)
pre-caches the app shell; HTML navigation is always network-first so users
see fresh content.

**Web Push notifications** are opt-in per browser and require VAPID keys:

1. Generate a key pair **once per environment** (rotation invalidates all
   subscriptions):

    ```bash
    node scripts/generate-vapid-keys.mjs
    ```

2. Paste the output into your `.env`:

    ```
    VAPID_PUBLIC_KEY=B...
    VAPID_PRIVATE_KEY=...
    VAPID_SUBJECT=mailto:admin@your-domain.example
    ```

3. Restart the app. `GET /api/notifications.web-push.publicKey` should now
   return `{ enabled: true, publicKey: "B..." }`.

4. Each user enables push **per device** under
   _Settings → Notifications → Browser notifications → Enable on this
   device_, then triggers _Send test notification_ to verify.

**Operational notes:**

- Subscriptions live in the `web_push_subscriptions` table. A 410 Gone
  response from the push service automatically prunes the row — no manual
  cleanup required.
- The Web Push channel is **opportunistic**: it never blocks the in-app or
  email path. Failures are logged at `warn` level only.
- Service-Worker scope is `/`. If you reverse-proxy Orimora under a
  sub-path you must adjust `start_url` and `scope` in
  `static/manifest.webmanifest` and rebuild.
- VAPID keys MUST be stable across deployments. Treat them like
  `SESSION_SECRET` — store in your secrets manager, never commit.

---

## Reverse Proxy (Nginx)

Place Orimora behind Nginx for TLS termination. Example config:

```nginx
server {
    listen 80;
    server_name orimora.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name orimora.example.com;

    ssl_certificate     /etc/nginx/certs/fullchain.pem;
    ssl_certificate_key /etc/nginx/certs/privkey.pem;

    # Security headers (complement the ones set by the app)
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;

    # Proxy HTTP requests
    location / {
        proxy_pass          http://app:3000;
        proxy_http_version  1.1;
        proxy_set_header    Host              $host;
        proxy_set_header    X-Real-IP         $remote_addr;
        proxy_set_header    X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header    X-Forwarded-Proto $scheme;

        # Required for SvelteKit form actions and session handling
        proxy_set_header    Upgrade           $http_upgrade;
        proxy_set_header    Connection        "upgrade";

        proxy_read_timeout  300s;
        client_max_body_size 50M;
    }
}
```

> The collaboration WebSocket (`/collab`) is served on the same port as the
> HTTP app — no separate proxy rule is needed.
>
> **Editing needs this WebSocket.** A document's text lives in its
> collaboration state, so the editor stays read-only until the connection
> stands. If a proxy or firewall does not pass the `Upgrade` header, documents
> open, but nobody can edit them; the editor says so after a few seconds.

---

## Scheduled Jobs (Cron)

Orimora requires a periodic call to clean up trashed documents and resend
pending invitations. Set up a cron job on your host or via a container:

```bash
# Every hour – adjust as needed
0 * * * * curl -s -X POST \
  -H "Authorization: Bearer $CRON_SECRET" \
  https://orimora.example.com/api/admin/cron.cleanup
```

Or use the included docker-compose service:

```yaml
# Add to docker-compose.prod.yml
  cron:
    image: curlimages/curl:latest
    restart: unless-stopped
    entrypoint: /bin/sh
    command: -c 'while true; do sleep 3600; curl -s -X POST -H "Authorization: Bearer $$CRON_SECRET" http://app:3000/api/admin/cron.cleanup; done'
    environment:
      CRON_SECRET: ${CRON_SECRET}
    networks:
      - internal
    depends_on:
      app:
        condition: service_healthy
```

---

## Updates

```bash
# Pull latest changes
git pull

# Rebuild and restart
docker compose -f docker-compose.prod.yml up -d --build

# Run any new migrations
docker compose -f docker-compose.prod.yml exec app yarn db:migrate
```

---

## Backup & Restore

### Database

```bash
# Backup
docker compose -f docker-compose.prod.yml exec postgres \
  pg_dump -U orimora orimora | gzip > backup-$(date +%Y%m%d-%H%M%S).sql.gz

# Restore
gunzip -c backup.sql.gz | docker compose -f docker-compose.prod.yml exec -T postgres \
  psql -U orimora orimora
```

### File Uploads

```bash
# Backup
docker run --rm -v orimora_uploads_data:/data alpine \
  tar czf - /data > uploads-backup-$(date +%Y%m%d).tar.gz

# Restore
cat uploads-backup.tar.gz | docker run --rm -i -v orimora_uploads_data:/data alpine \
  tar xzf - -C /
```

---

## Monitoring

The `/api/health` endpoint returns `200 OK` with `{ "ok": true }` when the
app and its database connection are healthy. Use this for:

- Docker healthchecks (already configured)
- Uptime monitoring (UptimeRobot, Betterstack, etc.)
- Load balancer health checks

---

## Troubleshooting

| Symptom                      | Likely Cause                  | Fix                                                           |
| ---------------------------- | ----------------------------- | ------------------------------------------------------------- |
| App crashes on start         | Missing required env var      | Check logs: `docker compose logs app`                         |
| "SESSION_SECRET must be set" | Required secret not in `.env` | Generate and add to `.env`                                    |
| Login redirects to wrong URL | `APP_URL` mismatch            | Set `APP_URL` to your actual public URL                       |
| Emails not sent              | SMTP not configured           | Set the `SMTP_*` vars; the startup log and login page say so  |
| Documents stay read-only     | WebSocket proxy misconfigured | Ensure Nginx passes `Upgrade` header (see proxy config above) |
| Migrations fail              | DB not reachable              | Wait for Postgres healthcheck, then re-run `db:migrate`       |

---

## Architecture

```
Browser
  │
  ├── HTTPS ──► Nginx (TLS termination)
  │                │
  │                ├── HTTP  ──► Orimora App (port 3000)
  │                │               ├── SvelteKit SSR + API routes
  │                │               ├── Hocuspocus collab server (same port, /collab path)
  │                │               ├── BullMQ background workers
  │                │               └── File upload handler
  │                │
  │                └── WS (/collab) ──► same Orimora App process
  │
  └── (internal)
        ├── PostgreSQL (persistent data)
        └── Redis (sessions, queues, rate limiting)
```
