# Server-Core: Config & Crypto

> Gilt für `src/lib/server/**` als Basis-Schicht (spezifischere Unterordner — `policies/`,
> `db/`, `services/`, `ai/`, `observability/`, `queues/`, `collaboration/`, `email/` — haben
> eigene `CLAUDE.md`, die zusätzlich greifen). Quelle: `config.ts`, `crypto.ts`.

## Config (`config.ts`) — die einzige Quelle für Env

- **Nie `process.env.*` direkt.** Aller Env-Zugriff läuft über das typisierte `config`-Objekt
  (geladen via `$env/dynamic/private`). Neue Variable → Feld in `config` ergänzen, nicht
  ad-hoc `env.X` im Feature-Code lesen.
- **`requireInProd(value, name, devFallback)`** für Pflicht-Secrets: in Produktion
  (`NODE_ENV=production`) **Hard-Fail beim Start** wenn ungesetzt („refusing to start with
  defaults"), im Dev/Build der Fallback. Build-Phase (`building`) nutzt immer den Fallback.
- **`isXConfigured()` / `validateOAuthConfig()`** — Feature-Gates und Start-Validierungen als
  Funktionen, nicht inline verstreut (`isGoogleOAuthConfigured`, `isMcpOAuthEnabled`,
  `isWebPushConfigured`, …).
- Required Vars (Coolify) bleiben konsistent mit `coolify`-Regel: `DATABASE_URL`,
  `SESSION_SECRET`, `MAGIC_LINK_SECRET`, `APP_URL`, `REDIS_URL`.

### Secret-Hygiene (blast-radius-getrennt)

- Jedes Subsystem hat sein **eigenes** HMAC-/Encryption-Secret mit Fallback-Kette für
  Zero-Config: `sessionSecret`, `magicLinkSecret`, `apiKeySecret`(+`apiKeySecretPrevious`
  für Rotation), `scimTokenSecret`, `emailChangeSecret`, `accountDeletionSecret`,
  `llmEncryptionKey`, `publishingEncryptionKey`, `identityEncryptionKey`, `mfaEncryptionKey`.
- **Fallback-Ketten nicht „aufräumen".** `A ?? B ?? C` ist Absicht (Zero-Config-Kompatibilität
  bestehender Deployments) — die Reihenfolge ändern bricht bereits gehashte/verschlüsselte
  Daten. Gehärtete Deployments setzen jeden Wert unabhängig (32+ Zeichen Zufall).
- Token werden **gehasht/verschlüsselt at rest** gespeichert, nie im Klartext; Secrets nie
  loggen (siehe Datenschutz im Root-`CLAUDE.md`).
- Secret-Rotation hat einen Pfad (z. B. `apiKeySecretPrevious`-Fenster) — beim Anlegen eines
  neuen Secrets den Rotations-/Doppelschreib-Pfad mitdenken.

## Crypto (`crypto.ts`) — AES-256-GCM

- Symmetrische Verschlüsselung über `encrypt(plaintext, keySecret)` /
  `decrypt(encrypted, keySecret)`. Format: `hex(iv):hex(authTag):hex(ciphertext)` — DB-safe.
  GCM ist authenticated: `decrypt` wirft bei Manipulation/ungültigem Tag. **Eigene
  Kryptografie nicht neu erfinden** — diese Helper nutzen.
- **Schlüssel muss 64 Hex-Zeichen (= 32 Byte, volle 256-Bit-Entropie) sein.** Alles andere
  fällt in den Zero-Padding-Fallback von `resolveKey` → **niedrige Entropie, nur Dev** (M-1).
- `validateEncryptionKeys()` läuft beim Start: warnt bei schwachen Prod-Keys, mit
  `ENCRYPTION_KEY_STRICT=true` **Hard-Fail**. Prüfung via `isStrong32ByteHexKey`.
- **Die Fallback-Derivation in `resolveKey` nie ohne Migration ändern** — sonst werden bereits
  unter einem Nicht-Hex-Key verschlüsselte Daten unentschlüsselbar.
- Für Vergleiche von Geheimnissen/Signaturen timing-safe arbeiten
  (`crypto.timingSafeEqual`) — kein `===` (vgl. Audit L-10, Cron-Secret).
