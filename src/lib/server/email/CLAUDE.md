# E-Mail

> Gilt für `src/lib/server/email/**`. Versand asynchron über die `email`-Queue
> (`queues/CLAUDE.md`). Lokal: Mailpit.

## Inhalte

- Alle nutzersichtbaren Texte sind **i18n** — die Sprache des Empfängers bestimmt das Locale
  (`email/translations.ts`), nicht das aktive Request-Locale des Absenders. Keine
  hardcodierten Strings (siehe i18n im Root-`CLAUDE.md`).
- Gemeinsames Layout über `email/layout.ts`; nicht pro Mail neu bauen.

## Datenschutz & Sicherheit

- **Keine Roh-E-Mail-Adressen loggen** (Audit M-7, DSGVO) — auch nicht beim Magic-Link-Login.
  IDs/Hashes statt Adressen; siehe Datenschutz-Abschnitt im Root-`CLAUDE.md`.
- Magic-Link- und Bestätigungs-Tokens (E-Mail-Wechsel, Account-Löschung) werden **gehasht at
  rest** mit dafür dedizierten HMAC-Secrets (`config.ts`: `magicLinkSecret`,
  `emailChangeSecret`, `accountDeletionSecret`) — Blast-Radius-Trennung. Token nie im Klartext
  speichern oder loggen.
- Versand ist „best effort" über die Queue: idempotent, Retries über Queue-Optionen.
