# Hintergrund-Jobs (BullMQ + Redis)

> Gilt für `src/lib/server/queues/**`. Quelle: `queues/index.ts`.

## Queues

Bestehende Queues: `email`, `webhook`, `webhook-cleanup`, `audit-export`, `backup`,
`git-mirror`, `push`, plus debounced Document-Updates. Eine neue Domäne → neue
`Queue`-Instanz mit explizitem Namen + Default-Job-Optionen, **nicht** bestehende Queues
zweckentfremden.

## Enqueue nur über die Helper

Nie roh `queue.add()` quer durchs Codebase — die exportierten Producer nutzen:
`queueEmail`, `queueWebhookDelivery`, `queuePushDelivery`, `queueFolderGitMirror`,
`queueDebouncedDocumentUpdate`. Sie kapseln Job-Namen, Optionen und Typen.

## Worker

- `startWorkers()` / `stopWorkers()` steuern den Lebenszyklus zentral. Graceful Shutdown:
  `stopWorkers()` im Shutdown-Pfad, sonst gehen In-Flight-Jobs verloren.
- **Ordering-kritische** Worker (z. B. `audit-export`-Drain) laufen mit **Concurrency 1** —
  diese Invariante nicht aufweichen.
- Repeatable Jobs (Scheduler) idempotent registrieren — kein Doppel-Schedule beim Neustart.

## Job-Konventionen

- Jobs müssen **idempotent** sein (At-least-once-Delivery; Retries und Re-Deliveries möglich).
- Job-Payloads klein halten: IDs statt ganzer Objekte; der Worker lädt frisch aus der DB.
- **Keine PII/Secrets** im Job-Payload (landen in Redis und in Job-Logs) — siehe Datenschutz
  im Root-`CLAUDE.md`.
- Fehler strukturiert loggen (`logger.error`, mit `jobId`), nicht schlucken — Retry/Backoff
  über die Queue-Optionen steuern.

## Backlog / Retry-Amplifikation (A3-L-19)

Retries vervielfachen die Queue-Tiefe: ein Job, der `attempts`-mal scheitert, durchläuft die
Queue `attempts`-mal. Bei einem länger gestörten Downstream (z. B. Webhook-Empfänger,
Mail-Relay) kann das zu einem aufschaukelnden Backlog → Redis-Memory-Druck führen.

- **Kein blindes Enqueue-Cap.** Arbeit still zu verwerfen ist schlimmer als ein sichtbarer
  Backlog. Stattdessen: **Tiefe sichtbar machen + alarmieren**.
- Der Operator-Endpoint `GET /api/admin/queue.health` meldet pro Queue
  `waiting/active/failed/delayed` und markiert eine Queue als `healthy: false`, sobald die
  Pending-Tiefe (`waiting + delayed`) den `BACKLOG_ALERT_THRESHOLD` (Default 5000)
  überschreitet — daran ein externes Alert hängen.
- **Vor High-Volume-Tenants:** Load-Test fahren und Schwellwert/`attempts`/`backoff` pro
  Deployment kalibrieren; ggf. Concurrency der betroffenen Worker erhöhen statt Retries.
