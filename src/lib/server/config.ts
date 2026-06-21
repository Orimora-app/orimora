import { env } from '$env/dynamic/private';
import { logger } from '$lib/server/logger';
import { isStrong32ByteHexKey } from '$lib/server/crypto';

let building = false;
try {
	const appEnv = await import('$app/environment');
	building = appEnv.building;
} catch {
	// In test environments $app/environment is unavailable
}

const DEV_SESSION_SECRET = 'dev-session-secret-min-32-chars-long';
const DEV_MAGIC_LINK_SECRET = 'dev-magic-link-secret-min-32-chars-long';
const DEV_LLM_KEY = 'dev-llm-key-000000000000000000000000000000';

function requireInProd(value: string | undefined, name: string, devFallback: string): string {
	if (value) return value;
	if (building) return devFallback;
	if ((env.NODE_ENV ?? 'development') === 'production') {
		throw new Error(`${name} must be set in production – refusing to start with defaults`);
	}
	return devFallback;
}

/**
 * Typed server configuration loaded via SvelteKit's $env/dynamic/private.
 * All values come from the .env file at startup – no direct process.env access.
 */
export const config = {
	databaseUrl: env.DATABASE_URL ?? 'postgresql://kb:kb_dev_password@localhost:5433/knowledgebase',
	redisUrl: env.REDIS_URL ?? 'redis://localhost:6379',
	sessionSecret: requireInProd(env.SESSION_SECRET, 'SESSION_SECRET', DEV_SESSION_SECRET),
	magicLinkSecret: requireInProd(
		env.MAGIC_LINK_SECRET,
		'MAGIC_LINK_SECRET',
		DEV_MAGIC_LINK_SECRET
	),
	/**
	 * HMAC secret for hashing API-key tokens at rest (closes F-01-010).
	 *
	 * Defaults to `MAGIC_LINK_SECRET` for backwards compatibility — existing
	 * deployments don't break because the underlying hash input stays the
	 * same as before. New / hardened deployments SHOULD set
	 * `API_KEY_SECRET` to an independent 32+ char random value so that:
	 *
	 *   - rotating the magic-link secret does not invalidate stored API
	 *     keys (different lifecycles, different blast radii)
	 *   - leakage of one secret via subsystem logs cannot forge tokens of
	 *     the other subsystem (defense-in-depth)
	 *
	 * To rotate to a separate secret on a live deployment, double-write
	 * via the api-keys service migration helper (re-issue API keys, since
	 * existing hashes cannot be migrated without the plaintext token).
	 */
	apiKeySecret: requireInProd(
		env.API_KEY_SECRET || env.MAGIC_LINK_SECRET,
		'API_KEY_SECRET',
		DEV_MAGIC_LINK_SECRET
	),
	/**
	 * Optional previous API-key HMAC secret for a seamless rotation window (E5.2).
	 * When set, `validateApiKey` also accepts keys hashed under this value, so an
	 * operator can switch `API_KEY_SECRET` to a new value, reissue keys over a
	 * window, then drop `API_KEY_SECRET_PREVIOUS`. Empty = single-key (normal).
	 */
	apiKeySecretPrevious: env.API_KEY_SECRET_PREVIOUS ?? '',
	/**
	 * HMAC secret for hashing SCIM provisioning tokens at rest (E2.3). Independent
	 * lifecycle/blast-radius from API keys; falls back to `API_KEY_SECRET` for
	 * convenience. Set `SCIM_TOKEN_SECRET` to a separate 32+ char random value in
	 * hardened deployments. Required in prod only when SCIM tokens are issued.
	 */
	scimTokenSecret: requireInProd(
		env.SCIM_TOKEN_SECRET || env.API_KEY_SECRET || env.MAGIC_LINK_SECRET,
		'SCIM_TOKEN_SECRET',
		DEV_MAGIC_LINK_SECRET
	),
	/**
	 * HMAC secret for hashing email-change confirmation tokens at rest
	 * (closes F-01-010).
	 *
	 * Defaults to `SESSION_SECRET` for backwards compatibility — existing
	 * pending-email-change tokens stay valid. New / hardened deployments
	 * SHOULD set `EMAIL_CHANGE_SECRET` to an independent 32+ char random
	 * value (same rationale as `apiKeySecret` above). The blast radius
	 * here is small (24h-expiring single-use tokens) but the architectural
	 * separation is the point.
	 */
	emailChangeSecret: requireInProd(
		env.EMAIL_CHANGE_SECRET || env.SESSION_SECRET,
		'EMAIL_CHANGE_SECRET',
		DEV_SESSION_SECRET
	),
	/**
	 * HMAC secret for hashing account-deletion confirmation tokens at rest
	 * (closes F-03-006). Same rationale as `emailChangeSecret`: dedicated
	 * secret for blast-radius separation, falls back to `SESSION_SECRET`
	 * for zero-config compatibility. Token TTL is 1h (hard-coded in the
	 * service) so the leak window is small even if this value is shared.
	 */
	accountDeletionSecret: requireInProd(
		env.ACCOUNT_DELETION_SECRET || env.SESSION_SECRET,
		'ACCOUNT_DELETION_SECRET',
		DEV_SESSION_SECRET
	),
	/**
	 * Idle-session timeout in days — a session is invalidated when its
	 * `last_activity_at` is older than this, even if `expires_at` (the
	 * absolute 30-day timeout) has not yet passed. Closes F-01-006
	 * (`security.mdc` S-02 — "Session-Timeout: konfigurierbar (Default 30
	 * Tage, idle 7 Tage)").
	 *
	 * Set to a number ≤ 0 to DISABLE the idle timeout entirely (only the
	 * absolute timeout remains). Useful for kiosk / single-purpose
	 * deployments. Default: 7.
	 */
	sessionIdleTimeoutDays: parseInt(env.SESSION_IDLE_TIMEOUT_DAYS ?? '7'),
	appUrl: env.APP_URL ?? 'http://localhost:5173',
	nodeEnv: env.NODE_ENV ?? 'development',
	smtp: {
		host: env.SMTP_HOST ?? 'localhost',
		port: parseInt(env.SMTP_PORT ?? '1026'),
		user: env.SMTP_USER ?? '',
		password: env.SMTP_PASSWORD ?? '',
		from: env.SMTP_FROM ?? 'noreply@localhost',
	},
	/** Secret for the cron cleanup endpoint. Must be set in production. */
	cronSecret: env.CRON_SECRET ?? '',
	/**
	 * Bearer token guarding GET /api/metrics (E4.2). When empty, the metrics
	 * endpoint is disabled (404) — set METRICS_TOKEN to enable Prometheus scraping.
	 */
	metricsToken: env.METRICS_TOKEN ?? '',
	/**
	 * Retention window for audit events, in days (E1.4). The cron cleanup
	 * endpoint deletes audit events older than this. Default 365 (1 year).
	 */
	auditRetentionDays: parseInt(env.AUDIT_RETENTION_DAYS ?? '365', 10),
	/**
	 * Error tracking (E4.4). Optional — empty DSN disables it. Works with any
	 * Sentry-compatible backend (sentry.io, self-hosted Sentry, GlitchTip): only
	 * the DSN changes, no code or vendor lock-in. Reports 5xx + auth failures only.
	 */
	sentry: {
		dsn: env.SENTRY_DSN ?? '',
		environment: env.SENTRY_ENVIRONMENT ?? env.NODE_ENV ?? 'development',
		release: env.SENTRY_RELEASE ?? '',
	},
	/**
	 * Audit SIEM export (E3.2). Stream the audit log to one or more sinks. The
	 * exporter is enabled iff at least one sink is configured. At-least-once with
	 * a persisted cursor; downstream dedups on the event id.
	 */
	auditExport: {
		// HTTP-webhook sink: POST { events: [...] }; optional HMAC over the body.
		httpUrl: env.AUDIT_EXPORT_HTTP_URL ?? '',
		httpSecret: env.AUDIT_EXPORT_HTTP_SECRET ?? '',
		// Syslog sink (RFC 5424) over udp|tcp.
		syslogHost: env.AUDIT_EXPORT_SYSLOG_HOST ?? '',
		syslogPort: parseInt(env.AUDIT_EXPORT_SYSLOG_PORT ?? '514', 10),
		syslogProtocol: env.AUDIT_EXPORT_SYSLOG_PROTOCOL === 'tcp' ? 'tcp' : 'udp',
		// File sink: append NDJSON to this path.
		filePath: env.AUDIT_EXPORT_FILE_PATH ?? '',
		// Drain tuning.
		flushIntervalSeconds: parseInt(env.AUDIT_EXPORT_FLUSH_INTERVAL_SECONDS ?? '60', 10),
		batchSize: parseInt(env.AUDIT_EXPORT_BATCH_SIZE ?? '500', 10),
		visibilityLagSeconds: parseInt(env.AUDIT_EXPORT_VISIBILITY_LAG_SECONDS ?? '10', 10),
	},
	/** Google OAuth (optional). Redirect URI: `{APP_URL}/auth/google/callback` */
	googleClientId: env.GOOGLE_CLIENT_ID ?? '',
	googleClientSecret: env.GOOGLE_CLIENT_SECRET ?? '',
	/** Microsoft Entra ID / Azure AD (optional). Redirect URI: `{APP_URL}/auth/microsoft/callback` */
	microsoftTenantId: env.MICROSOFT_TENANT_ID ?? 'common',
	microsoftClientId: env.MICROSOFT_CLIENT_ID ?? '',
	microsoftClientSecret: env.MICROSOFT_CLIENT_SECRET ?? '',
	/** Generic OIDC (optional). Redirect URI: `{APP_URL}/auth/oidc/callback` */
	oidcIssuer: env.OIDC_ISSUER ?? '',
	oidcClientId: env.OIDC_CLIENT_ID ?? '',
	oidcClientSecret: env.OIDC_CLIENT_SECRET ?? '',
	/** Space-separated scopes for OIDC authorization request */
	oidcScope: env.OIDC_SCOPE ?? 'openid email profile',
	/**
	 * SAML Service-Provider signing key pair (E2.2). One instance-wide key signs
	 * AuthnRequests and is published in the SP metadata. PEM strings. Only needed
	 * when a team has an enabled SAML provider; the SAML routes 503 if a provider
	 * is configured but these are unset. `\n` escapes in the env value are
	 * unescaped so the key can live on a single line.
	 */
	samlSpPrivateKey: (env.SAML_SP_PRIVATE_KEY ?? '').replace(/\\n/g, '\n'),
	samlSpCert: (env.SAML_SP_CERT ?? '').replace(/\\n/g, '\n'),
	/** Shared secret between SvelteKit and Hocuspocus (optional extra layer) */
	collabSecret: env.COLLAB_SECRET ?? '',
	/** Max concurrent WebSocket connections per Hocuspocus instance */
	collabMaxConnections: parseInt(env.COLLAB_MAX_CONNECTIONS ?? '50'),
	/**
	 * Max bytes for a persisted Yjs state per document (F-07-004).
	 *
	 * Enforced both at the service layer (`Database.store`) and via a
	 * database CHECK constraint (`yjs_documents_state_max_size`). Bumping
	 * the limit means changing this default AND adding a follow-up SQL
	 * migration that recreates the constraint with the new ceiling.
	 *
	 * Default 8 MB. Lower values reject smaller payloads earlier; higher
	 * values increase Hocuspocus RSS proportionally to active connections.
	 */
	collabMaxYjsStateBytes: parseInt(env.COLLAB_MAX_YJS_STATE_BYTES ?? String(8 * 1024 * 1024)),
	/**
	 * 64-char hex key (32 bytes) for AES-256-GCM encryption of stored LLM API keys.
	 * Generate with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
	 */
	llmEncryptionKey: requireInProd(env.LLM_ENCRYPTION_KEY, 'LLM_ENCRYPTION_KEY', DEV_LLM_KEY),
	/**
	 * 64-char hex key (32 bytes) for AES-256-GCM encryption of publishing channel
	 * transport credentials (webhook secrets, Git PATs, SSH keys).
	 * Generate with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
	 */
	publishingEncryptionKey: requireInProd(
		env.PUBLISHING_ENCRYPTION_KEY,
		'PUBLISHING_ENCRYPTION_KEY',
		'dev-publishing-encryption-key-pad'
	),
	/**
	 * AES-256-GCM key for the folder-connection git-mirror config (repo URL +
	 * branch + path + PAT). Dedicated key so git-mirror outlives the curated
	 * publishing teardown; falls back to `publishingEncryptionKey` so existing
	 * deployments keep working with zero new config. Don't reorder this chain —
	 * it would orphan already-encrypted configs. (`||` so an empty env also falls back.)
	 */
	gitMirrorEncryptionKey:
		env.GIT_MIRROR_ENCRYPTION_KEY ||
		requireInProd(
			env.PUBLISHING_ENCRYPTION_KEY,
			'PUBLISHING_ENCRYPTION_KEY',
			'dev-publishing-encryption-key-pad'
		),
	/**
	 * 64-char hex key (32 bytes) for AES-256-GCM encryption of email job payloads
	 * in the BullMQ/Redis queue (A3-H-16). The rendered email body carries
	 * magic-link / email-change / account-deletion tokens in its links, so the
	 * payload must not sit in Redis as cleartext. Falls back to
	 * `PUBLISHING_ENCRYPTION_KEY` for zero-config; set an independent value for
	 * blast-radius separation.
	 */
	emailQueueSecret: requireInProd(
		env.EMAIL_QUEUE_SECRET || env.PUBLISHING_ENCRYPTION_KEY,
		'EMAIL_QUEUE_SECRET',
		'dev-email-queue-encryption-key-x'
	),
	/**
	 * 64-char hex key (32 bytes) for AES-256-GCM encryption of per-team identity-
	 * provider config (OIDC/SAML client secrets) at rest (E2.1). Falls back to
	 * `PUBLISHING_ENCRYPTION_KEY` for zero-config; set an independent value for
	 * blast-radius separation. Generate:
	 *   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
	 */
	identityEncryptionKey: requireInProd(
		env.IDENTITY_ENCRYPTION_KEY || env.PUBLISHING_ENCRYPTION_KEY,
		'IDENTITY_ENCRYPTION_KEY',
		'dev-identity-encryption-key-pad-'
	),
	/**
	 * 64-char hex key for AES-256-GCM encryption of TOTP secrets at rest (E2.5).
	 * Falls back to `IDENTITY_ENCRYPTION_KEY` for zero-config; set an independent
	 * value for blast-radius separation.
	 */
	mfaEncryptionKey: requireInProd(
		env.MFA_ENCRYPTION_KEY || env.IDENTITY_ENCRYPTION_KEY || env.PUBLISHING_ENCRYPTION_KEY,
		'MFA_ENCRYPTION_KEY',
		'dev-mfa-encryption-key-padding-x'
	),
	/**
	 * HMAC secret for hashing MFA backup codes at rest (E2.5). Falls back to
	 * `API_KEY_SECRET`; set an independent 32+ char value in hardened deployments.
	 */
	mfaBackupCodeSecret: requireInProd(
		env.MFA_BACKUP_CODE_SECRET || env.API_KEY_SECRET || env.MAGIC_LINK_SECRET,
		'MFA_BACKUP_CODE_SECRET',
		DEV_MAGIC_LINK_SECRET
	),
	/**
	 * Comma-separated additional allowed Git Mirror hosts beyond the built-in list
	 * (github.com, gitlab.com, bitbucket.org, codeberg.org).
	 * Example: "git.company.com,gitea.internal.example.com"
	 */
	gitMirrorAllowedHosts: (env.GIT_MIRROR_ALLOWED_HOSTS ?? '')
		.split(',')
		.map((h) => h.trim())
		.filter(Boolean),

	/**
	 * Additional allowed Origins for the same-origin allowlist used by
	 * defense-in-depth checks (WebSocket upgrade in `handleCollabUpgrade`,
	 * future Origin-pinned endpoints). Comma-separated list of fully-
	 * qualified origins (`scheme://host[:port]`). The canonical app
	 * origin (`APP_URL`) is always included implicitly — only set this
	 * for staging hosts, alternate custom domains, or reverse-proxy
	 * fronts that share the same backend session store.
	 *
	 * Example: "https://staging.orimora.example,https://acme.orimora.app"
	 */
	extraAllowedOrigins: (env.EXTRA_ALLOWED_ORIGINS ?? '')
		.split(',')
		.map((o) => o.trim())
		.filter(Boolean),

	/**
	 * CORS allowlist for the public `/api/v1/*` surface (L-7). Comma-separated
	 * list of fully-qualified origins (`scheme://host[:port]`). When set, only a
	 * matching `Origin` is reflected in `Access-Control-Allow-Origin`; non-matching
	 * cross-origin browser requests get no CORS headers (and are blocked by the
	 * browser). When EMPTY (default), the API keeps the permissive `*` behaviour —
	 * acceptable because v1 uses bearer-key auth with no cookies/credentials, so a
	 * wildcard cannot expose a victim's authenticated data. Set this to lock the
	 * browser-facing surface to known first-party origins.
	 */
	apiCorsAllowedOrigins: (env.API_CORS_ALLOWED_ORIGINS ?? '')
		.split(',')
		.map((o) => o.trim())
		.filter(Boolean),

	/** When false, only invited users and the very first user (admin setup) can register. */
	allowRegistration: (env.ALLOW_REGISTRATION ?? 'true') === 'true',
	backup: {
		enabled: (env.BACKUP_ENABLED ?? 'false') === 'true',
		path: env.BACKUP_PATH ?? '/backups/orimora',
		retentionDaily: parseInt(env.BACKUP_RETENTION_DAILY ?? '7'),
		retentionWeekly: parseInt(env.BACKUP_RETENTION_WEEKLY ?? '4'),
		// A3-M-33: pre-migration snapshots (DR-9) were retained forever (never
		// pruned by rotateBackups) → unbounded disk growth on the backup volume.
		// Keep the newest N; one is created per deploy that runs migrations.
		retentionPreMigration: parseInt(env.BACKUP_RETENTION_PRE_MIGRATION ?? '10'),
		schedule: env.BACKUP_SCHEDULE ?? '0 3 * * *',
		s3Bucket: env.BACKUP_S3_BUCKET ?? '',
		// F-22-009: 5min hardcoded was insufficient for multi-GB
		// production DBs. Raise via BACKUP_PG_DUMP_TIMEOUT_MS when the
		// scheduled backup starts timing out.
		pgDumpTimeoutMs: parseInt(env.BACKUP_PG_DUMP_TIMEOUT_MS ?? '300000'),
		// DR-4: off-site replication target. An rclone remote path, e.g.
		// `mybackup:orimora` (SFTP/B2/WebDAV/… — S3-free). Empty = no off-site.
		// rclone reads its own config from RCLONE_CONFIG_* env or rclone.conf.
		rcloneRemote: env.BACKUP_RCLONE_REMOTE ?? '',
		// DR-4: advanced escape hatch — a command run with each egress artifact
		// path as its argument (for targets rclone can't reach). Empty = unused.
		postHook: env.BACKUP_POST_HOOK ?? '',
	},
	/**
	 * Web Push (VAPID) keys used to sign push notifications. Generate once via
	 *   `node scripts/generate-vapid-keys.mjs`
	 * and persist to your .env. The public key is also exposed (read-only) to
	 * the browser via /api/notifications.web-push.publicKey so the Service
	 * Worker subscription can be created. Subject MUST be a mailto: or https:
	 * URL identifying the application owner — required by RFC 8292.
	 *
	 * If any of the three values is empty, the Web-Push channel is silently
	 * disabled (subscribe API returns 503, dispatcher skips the fan-out).
	 */
	webPush: {
		publicKey: env.VAPID_PUBLIC_KEY ?? '',
		privateKey: env.VAPID_PRIVATE_KEY ?? '',
		subject: env.VAPID_SUBJECT ?? '',
	},
	webhook: {
		/**
		 * Rolling time window (seconds) used to calculate the failure rate.
		 * Default: 3600 (1 hour).
		 */
		failureTimeWindowSeconds: parseInt(env.WEBHOOK_FAILURE_TIME_WINDOW_SECONDS ?? '3600'),
		/**
		 * Failure rate (0–100) at which the webhook is auto-disabled within the time window.
		 * Default: 80 (disable when ≥80% of deliveries in the window failed).
		 */
		failureRateThreshold: parseInt(env.WEBHOOK_FAILURE_RATE_THRESHOLD ?? '80'),
		/**
		 * Minimum number of deliveries within the window before failure-rate analysis runs.
		 * Prevents false positives on newly created webhooks.
		 */
		minDeliveriesForAnalysis: 10,
		/** How long to retain webhook delivery logs (days). Default: 7. */
		deliveryRetentionDays: parseInt(env.WEBHOOK_DELIVERY_RETENTION_DAYS ?? '7'),
	},
	/**
	 * F-22-005: outbound-delivery auto-pause + delivery-log retention. Shared by
	 * the surviving outbound features after the curated-channel teardown: the
	 * "Senden an" push endpoints (`checkAndPausePushEndpoint`) and folder
	 * git-mirror connections (`checkAndPauseGitMirrorConnection`). Env vars keep
	 * the historical `PUBLISHING_*` names for deployment compatibility.
	 *
	 * The auto-pause logic mirrors `_checkAndDisableWebhook`: rolling window +
	 * failure RATE + minimum sample size (rather than counting all failures since
	 * creation, which let an occasionally-flaky target silently freeze). Git-mirror
	 * uses a stricter window + lower sample threshold since its failures are
	 * usually fatal (auth/config), so a broken PAT pauses within minutes.
	 */
	publishingChannel: {
		/**
		 * Rolling time window (seconds) used to calculate the failure rate.
		 * Default: 3600 (1 hour) for push-endpoint delivery.
		 */
		failureTimeWindowSeconds: parseInt(
			env.PUBLISHING_CHANNEL_FAILURE_TIME_WINDOW_SECONDS ?? '3600'
		),
		/**
		 * Failure rate (0–100) at which a push endpoint is auto-paused.
		 * Default: 80 (pause when ≥80% of deliveries in the window failed).
		 */
		failureRateThreshold: parseInt(env.PUBLISHING_CHANNEL_FAILURE_RATE_THRESHOLD ?? '80'),
		/**
		 * Minimum number of deliveries within the window before failure-rate analysis runs.
		 * Prevents false positives on a newly created endpoint.
		 */
		minDeliveriesForAnalysis: parseInt(
			env.PUBLISHING_CHANNEL_MIN_DELIVERIES_FOR_ANALYSIS ?? '10'
		),
		/**
		 * Git-Mirror failures are usually fatal (auth/config bugs) — stricter
		 * window + lower sample threshold so a broken PAT pauses within minutes
		 * instead of after 100+ retries.
		 */
		gitMirrorFailureTimeWindowSeconds: parseInt(
			env.PUBLISHING_GIT_MIRROR_FAILURE_TIME_WINDOW_SECONDS ?? '1800'
		),
		gitMirrorFailureRateThreshold: parseInt(
			env.PUBLISHING_GIT_MIRROR_FAILURE_RATE_THRESHOLD ?? '90'
		),
		gitMirrorMinDeliveriesForAnalysis: parseInt(
			env.PUBLISHING_GIT_MIRROR_MIN_DELIVERIES_FOR_ANALYSIS ?? '5'
		),
		/** How long to retain push-endpoint delivery logs (days). Default: 30. */
		deliveryRetentionDays: parseInt(env.PUBLISHING_DELIVERY_RETENTION_DAYS ?? '30'),
	},
	/**
	 * F-03-021: per-team storage quota foundation.
	 *
	 * The default applies to any team that has NULL in
	 * `teams.storage_quota_bytes` — system admins can override per-team
	 * via the storage admin UI without restarting the app. The warn
	 * threshold controls the percentage at which the UI flips its
	 * progress bar from green to amber (real block always happens at
	 * 100 % regardless of this value).
	 *
	 * Per-user soft limits have NO platform default — NULL means "no
	 * individual cap, only the surrounding team quota applies". This
	 * keeps the simple "we just bought Orimora and don't care about
	 * per-user accounting" case zero-config.
	 */
	storage: {
		defaultTeamQuotaBytes: parseInt(
			env.DEFAULT_TEAM_STORAGE_QUOTA_BYTES ?? String(5 * 1024 * 1024 * 1024)
		),
		warnPercent: parseInt(env.STORAGE_QUOTA_WARN_PERCENT ?? '80'),
		/**
		 * Where user uploads (attachments, avatars, team logos) are stored.
		 *   `local` (default) — on disk under `<cwd>/uploads`, served by the app.
		 *   `s3`              — an S3-compatible bucket (AWS S3, MinIO, Cloudflare R2,
		 *                       Backblaze B2), served via short-lived presigned URLs.
		 * See `internal/backlog/design-s3-object-storage.md`.
		 *
		 * Set EXPLICITLY, never auto-detected from `S3_*`: flipping it on a running
		 * deployment orphans existing local files until a backfill runs, so it is a
		 * deliberate deploy-time decision. When `driver === 's3'`, the bucket +
		 * credentials are required in production (see `validateStorageConfig`).
		 */
		driver: (env.STORAGE_DRIVER ?? 'local') === 's3' ? ('s3' as const) : ('local' as const),
		s3: {
			bucket: env.S3_BUCKET ?? '',
			region: env.S3_REGION ?? 'us-east-1',
			/** Custom endpoint for non-AWS S3 (MinIO/R2/B2). Empty = real AWS S3. */
			endpoint: env.S3_ENDPOINT ?? '',
			accessKey: env.S3_ACCESS_KEY ?? '',
			secretKey: env.S3_SECRET_KEY ?? '',
			/** MinIO and some self-hosted gateways need path-style addressing. */
			forcePathStyle: (env.S3_FORCE_PATH_STYLE ?? 'false') === 'true',
			/** Lifetime of the presigned GET URLs the serving routes redirect to. */
			presignTtlSeconds: parseInt(env.S3_PRESIGN_TTL_SECONDS ?? '300'),
		},
	},
	/**
	 * MCP OAuth 2.1 + Dynamic Client Registration (RFC 7591/7636/8414/9728).
	 *
	 * Lets the Claude mobile app and claude.ai Custom Connectors authorize
	 * against the MCP endpoint (`/api/mcp`) via a browser OAuth flow, in
	 * addition to the existing `kb_…` Bearer API keys (which stay unchanged
	 * for Desktop/Cursor/Obsidian). The authorization-server `issuer` is the
	 * canonical `APP_URL` — set that to your public https origin before
	 * enabling in production, otherwise discovery hands out localhost URLs.
	 */
	oauth: {
		/**
		 * Master switch for the OAuth authorization server. When false, the
		 * `/.well-known/oauth-*` discovery routes 404 (with `no-store` so a
		 * later enable is picked up immediately) and the MCP 401 omits the
		 * `resource_metadata` hint — i.e. the server presents as Bearer-only.
		 */
		enabled: (env.MCP_OAUTH_ENABLED ?? 'true') === 'true',
		/**
		 * Custom redirect-URI schemes accepted during DCR, in addition to the
		 * always-allowed `https://` and `http://localhost`. Native apps register
		 * a private-use scheme (RFC 8252 §7.1). Comma-separated.
		 */
		allowedAppSchemes: (env.MCP_OAUTH_ALLOWED_APP_SCHEMES ?? 'claude://')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean),
		/**
		 * Browser origins allowed to call the OAuth + well-known + MCP surface
		 * cross-origin (claude.ai). Comma-separated. Credentials are never
		 * allowed (tokens travel in the Authorization header, not cookies), so
		 * this is an allowlist of script origins for fetch/XHR preflight.
		 */
		corsOrigins: (env.MCP_OAUTH_CORS_ORIGINS ?? 'https://claude.ai,https://www.claude.ai')
			.split(',')
			.map((o) => o.trim())
			.filter(Boolean),
		/** Access-token lifetime (seconds). Default 1 h. */
		accessTokenTtlSeconds: parseInt(env.MCP_OAUTH_ACCESS_TOKEN_TTL_SECONDS ?? '3600'),
		/** Refresh-token lifetime (seconds). Default 30 d. */
		refreshTokenTtlSeconds: parseInt(env.MCP_OAUTH_REFRESH_TOKEN_TTL_SECONDS ?? '2592000'),
		/** Authorization-code lifetime (seconds). Short by design (RFC 6749 §4.1.2). */
		authCodeTtlSeconds: parseInt(env.MCP_OAUTH_AUTH_CODE_TTL_SECONDS ?? '60'),
		/** Per-IP DCR rate limit (registrations/hour). */
		registerRateLimitPerHour: parseInt(env.OAUTH_REGISTER_RATE_LIMIT_PER_HOUR ?? '10'),
		/**
		 * HMAC secret for hashing OAuth codes/tokens at rest. Falls back to
		 * `API_KEY_SECRET` (then `MAGIC_LINK_SECRET`) for zero-config; set an
		 * independent value for blast-radius separation from the API-key store.
		 */
		tokenSecret: requireInProd(
			env.MCP_OAUTH_TOKEN_SECRET || env.API_KEY_SECRET || env.MAGIC_LINK_SECRET,
			'MCP_OAUTH_TOKEN_SECRET',
			DEV_MAGIC_LINK_SECRET
		),
	},
} as const;

export const isDev = config.nodeEnv === 'development';
export const isProd = config.nodeEnv === 'production';

/**
 * M-1 — surface weak at-rest encryption keys.
 *
 * `crypto.resolveKey` silently zero-pads any non-64-hex secret, producing a
 * low-entropy AES-256 key that protects every tenant's stored LLM/AI provider
 * keys, webhook secrets and Git PATs. `requireInProd` guarantees the keys are
 * *set* in production but never validated their *format*. This check warns
 * loudly at startup when a production key is not a proper 32-byte hex string.
 *
 * It is non-breaking by default (the derivation is unchanged, so existing
 * encrypted data still decrypts). Set `ENCRYPTION_KEY_STRICT=true` to upgrade
 * the warning to a hard boot failure once all encryption keys are confirmed to
 * be 64-char hex — generate one with:
 *   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
 */
export function validateEncryptionKeys(): void {
	if (!isProd || building) return;
	const strict = (env.ENCRYPTION_KEY_STRICT ?? 'false') === 'true';
	const keys: ReadonlyArray<readonly [string, string]> = [
		['LLM_ENCRYPTION_KEY', config.llmEncryptionKey],
		['PUBLISHING_ENCRYPTION_KEY', config.publishingEncryptionKey],
		['MFA_ENCRYPTION_KEY', config.mfaEncryptionKey],
		// A3-M-30: the identity key encrypts per-team SSO/cert config (OIDC client
		// secrets, SAML certs) — a weak one is as dangerous as the others, so it
		// must be in the weak-key start-up check too.
		['IDENTITY_ENCRYPTION_KEY', config.identityEncryptionKey],
	];
	for (const [name, value] of keys) {
		if (isStrong32ByteHexKey(value)) continue;
		const message =
			`${name} is not a 64-char hex key — at-rest encryption entropy is severely ` +
			`weakened. Rotate to a 32-byte hex key generated via ` +
			`\`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"\`.`;
		if (strict) {
			throw new Error(`${message} (ENCRYPTION_KEY_STRICT=true — refusing to start)`);
		}
		logger.warn('weak_encryption_key', { key: name });
	}
}

// Validate once at module load (config is a singleton). No-op outside production.
validateEncryptionKeys();

/** True when Google OAuth env vars are set (enables `/auth/google` routes and login button). */
export function isGoogleOAuthConfigured(): boolean {
	return config.googleClientId.length > 0 && config.googleClientSecret.length > 0;
}

/** True when Microsoft Entra ID env vars are set (enables `/auth/microsoft` routes and login button). */
export function isMicrosoftOAuthConfigured(): boolean {
	return config.microsoftClientId.length > 0 && config.microsoftClientSecret.length > 0;
}

/** True when OIDC issuer + client credentials are set (enables `/auth/oidc` routes and login button). */
export function isOidcOAuthConfigured(): boolean {
	return (
		config.oidcIssuer.length > 0 &&
		config.oidcClientId.length > 0 &&
		config.oidcClientSecret.length > 0
	);
}

/** True when VAPID keys + subject are configured (enables Web-Push channel). */
export function isWebPushConfigured(): boolean {
	return (
		config.webPush.publicKey.length > 0 &&
		config.webPush.privateKey.length > 0 &&
		config.webPush.subject.length > 0
	);
}

/**
 * EC-4: heuristic "is a real SMTP server wired up?" used to gate email-dependent
 * UI (email change, invites, magic-link settings). It's a config-presence check,
 * not a liveness probe — `verifySmtpConnection()` in `email/index.ts` does the
 * actual connect when certainty is needed. The default `localhost:1026` is the
 * Mailpit dev placeholder: in production it means "unconfigured" (gate the UI),
 * but in dev Mailpit genuinely delivers, so mail features stay usable.
 */
export function isSmtpConfigured(): boolean {
	const host = config.smtp.host.trim();
	if (host.length === 0) return false;
	const isPlaceholder = host === 'localhost' || host === '127.0.0.1';
	if (isPlaceholder && config.nodeEnv === 'production') return false;
	return true;
}

/** True when the MCP OAuth 2.1 authorization server is enabled. */
export function isMcpOAuthEnabled(): boolean {
	return config.oauth.enabled;
}

/**
 * Canonical OAuth issuer / public base URL = `APP_URL` without trailing slash.
 * All discovery metadata + redirect URLs are derived from this; it MUST be the
 * publicly reachable https origin in production.
 */
export function oauthIssuer(): string {
	return config.appUrl.replace(/\/$/, '');
}

/**
 * Warn loudly when OAuth is enabled in production but `APP_URL` was never set
 * to a real public origin — discovery would otherwise advertise localhost URLs
 * and every mobile client would fail silently. Non-fatal: existing deployments
 * that don't use MCP must still boot.
 */
export function validateOAuthConfig(): void {
	if (!isProd || building || !config.oauth.enabled) return;
	const issuer = oauthIssuer();
	if (issuer.startsWith('http://localhost') || issuer.startsWith('http://127.0.0.1')) {
		logger.warn('mcp_oauth_enabled_without_public_app_url', {
			issuer,
			hint: 'Set APP_URL to your public https origin or set MCP_OAUTH_ENABLED=false.',
		});
	} else if (issuer.startsWith('http://')) {
		logger.warn('mcp_oauth_issuer_not_https', {
			issuer,
			hint: 'OAuth discovery should advertise an https issuer in production.',
		});
	}
}

/** True when uploads are stored in an S3-compatible bucket (not on local disk). */
export function isS3Storage(): boolean {
	return config.storage.driver === 's3';
}

/**
 * Hard-fail at startup (production) when `STORAGE_DRIVER=s3` but the bucket or
 * credentials are missing — refusing to boot beats silently dropping every
 * upload and 500-ing every image request. No-op for the local driver, during
 * the build phase, or outside production (a warning instead, for dev).
 */
export function validateStorageConfig(): void {
	if (building || config.storage.driver !== 's3') return;
	const { bucket, accessKey, secretKey } = config.storage.s3;
	const missing = [
		!bucket && 'S3_BUCKET',
		!accessKey && 'S3_ACCESS_KEY',
		!secretKey && 'S3_SECRET_KEY',
	].filter((v): v is string => Boolean(v));
	if (missing.length === 0) return;
	if (isProd) {
		throw new Error(
			`STORAGE_DRIVER=s3 but missing required config: ${missing.join(', ')}. Refusing to start.`
		);
	}
	logger.warn('storage_s3_incomplete_config', {
		missing,
		hint: 'Set the S3_* variables or STORAGE_DRIVER=local.',
	});
}

// Validate once at module load (config is a singleton). No-op outside production.
validateOAuthConfig();
validateStorageConfig();
