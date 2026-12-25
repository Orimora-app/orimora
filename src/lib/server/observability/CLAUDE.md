# Logging, Metriken & Error-Tracking

> Gilt für `src/lib/server/observability/**` und für **jede** Logging-Stelle im Code.
> Quelle: `#lib/logger.ts`, `server/logger.ts`, `observability/{metrics,error-tracker,
request-context}.ts`. Setzt die Projektregel „kein `console.*`, strukturiertes Logging" um.

## Logger

- **Nie** `console.log`/`console.error` in Produktionscode (F-07-010). Immer `logger` aus
  `#lib/server/logger` (Server) bzw. `#lib/logger` (isomorph, auch Client).
- Strukturiert: `logger.info('Message', { key: value })`. `Error`-Objekte im Context werden
  korrekt serialisiert (`name`/`message`/`stack`/`cause`) — Fehler **als** `error`-Feld
  übergeben, nicht in den Message-String interpolieren.
- Server-Logs tragen automatisch die per-Request `correlationId` (via AsyncLocalStorage,
  `setAmbientContextProvider`). Nichts manuell anhängen.
- Prod: JSON-Zeilen (eine pro Log). Dev: lesbares `[LEVEL] msg {ctx}`.

## ⚠️ Der Logger redigiert KEINE PII — der Error-Tracker schon

Das ist die wichtigste Unterscheidung:

|                                             | scrubbt Secrets/PII?                                                   |
| ------------------------------------------- | ---------------------------------------------------------------------- |
| `logger.*` (Logging)                        | **Nein** — Context wird 1:1 ausgegeben                                 |
| `error-tracker` (`scrubString`/`scrubDeep`) | **Ja** — URLs-Creds, Bearer, JWT, E-Mail, sensible Keys → `[redacted]` |

Konsequenz: **Niemals PII oder Secrets in den `logger`-Context geben.** Keine Roh-E-Mail
(Audit M-7: Klartext-Email beim Magic-Link-Login war ein DSGVO-Finding), keine Tokens,
Passwörter, Session-IDs, Provider-Keys, Dokumentinhalte. Logge stattdessen IDs/Hashes
(`userId`, `tokenHash`). Siehe Datenschutz-Abschnitt im Root-`CLAUDE.md`.

## Metriken (`metrics.ts`, Prometheus)

- Registry + Counter/Histogram-Bundle. Über die Helper schreiben, nicht direkt:
  `recordAuditMetric`, `recordRateLimitBlock`, `recordAuthAttempt(method, 'success'|'failure')`.
- Bestehende Serien: `httpRequestsTotal`, `httpRequestDuration`, `authAttemptsTotal`,
  `rateLimitBlocksTotal`, `auditEventsTotal`, `auditWriteFailuresTotal`. Neue Metrik → ins Bundle, nicht ad-hoc anlegen.
- **Keine hoch-kardinalen Labels** (keine User-IDs/Doc-IDs als Label) — das sprengt die TSDB.
- **Audit-Schreibfehler nie selbst schlucken.** Best-effort-Audit läuft über `auditBestEffort`
  (`services/audit.ts`). Scheitert der Eintrag, zählt `services/audit-write-failures.ts` ihn als
  Metrik (`audit_write_failures_total`) und je Team in Redis für den Hinweis auf der
  Admin-Audit-Seite. Kein eigenes `try/catch` oder `.catch()` um `logAuditEvent`.
- `renderMetrics()` liefert den `/metrics`-Scrape-Body.

## Error-Tracking (`error-tracker.ts`)

- Unerwartete Fehler über den Tracker (`getErrorTracker().capture(...)`), nicht nur loggen.
- Level: `fatal` | `error` | `warning`. Context wird vor Versand **gescrubbt** (`scrubDeep`):
  Keys mit `pass|secret|token|cookie|authorization|api[-_]?key` → `[redacted]`, Strings via
  `scrubString`. Trotzdem: keine Roh-PII reinreichen (defense-in-depth, nicht darauf verlassen).
- DSN optional (`parseDsn`); ohne DSN no-op — Code muss auch ohne Tracker laufen.

## Request-Context

- `runWithRequestContext(ctx, fn)` setzt pro Request `correlationId` (im Hook verdrahtet).
- `getCorrelationId()` für Korrelation; nicht durch die ganze Call-Chain durchreichen —
  der Logger zieht sie ambient.
