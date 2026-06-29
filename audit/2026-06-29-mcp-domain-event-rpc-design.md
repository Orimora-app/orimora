# Design-Doc: stdio-MCP-Domain-Events über App-RPC (E-1)

- **Datum:** 2026-06-29
- **Status:** Vorschlag zur Diskussion. **Sicherheitssensibel** (neuer interner RPC, der ausgehende
  Webhooks/Push auslöst) — vor Umsetzung reviewen. Sign-off abwarten.
- **Grundlage:** `audit/2026-06-29-gamification-events-notifications-audit.md` (E-1). Folgt dem
  Muster der Body-Write-Konsolidierung (`audit/2026-06-27-mcp-collab-write-yjs-design.md`).
- **Vorarbeit (bereits gemerged):** fail-loud-Guard in `event-bus.ts` — der Verlust ist jetzt
  sichtbar (Warnung), aber noch nicht behoben.

## 1. Problem

Der stdio-MCP-Prozess (`src/mcp-server/index.ts`, `yarn mcp`, Claude Desktop/Cursor) importiert
`hooks.server.ts` nie → registriert **keine** Bus-Subscriber. Seine Tool-Handler rufen aber
`emitDocumentCreated` / `emitDocumentContentUpdated` (→ `bus.emit`) direkt. Ergebnis: für
stdio-MCP-Clients feuern **Outbound-Webhooks, push-auto-send und git-mirror nie** bei
`create_document`, `copy_document`, `quick_capture`, publish, delete, Tag-Änderungen.

**Gedeckt** ist nur der Body-Schreibpfad: im Remote-Modus (`ORIMORA_API_URL` gesetzt) laufen
Body-Writes über `/api/internal/body-command`, das **im App-Prozess** re-emittiert (dort gibt es
Subscriber). Die Nicht-Body-Mutationen umgehen diese Brücke.

Verworfene Alternative: Subscriber im stdio-Prozess registrieren. Das liefe BullMQ-Enqueue +
Redis-Verbindungen im Kindprozess und dupliziert Logik — widerspricht dem bewussten Design
„App-Prozess besitzt Bus + Worker" (Event-Bus-Audit P1.2).

## 2. Ziel-Architektur

Ein **transport-bewusster Domain-Event-Emitter**, analog zur transport-bewussten `McpBodyService`:

| Transport                                | Emitter                                                                   |
| ---------------------------------------- | ------------------------------------------------------------------------- |
| HTTP-MCP (läuft im App-Prozess)          | direkt `bus.emit` (Subscriber vorhanden)                                  |
| stdio-MCP, `ORIMORA_API_URL` gesetzt     | POST an neuen RPC `/api/internal/domain-event` → App-Prozess re-emittiert |
| stdio-MCP, guarded-legacy (kein API-URL) | No-op + fail-loud-Warnung (wie heute, aber sichtbar)                      |

`createMcpServer(db, auth, { bodyService, emitDomainEvent })` bekommt den Emitter injiziert
(Default = in-process). Die MCP-Tool-Handler rufen `ctx.emitDomainEvent(...)` statt der rohen
`emitDocument*`-Helfer.

## 3. Der RPC — Sicherheitsmodell (der heikle Teil)

`POST /api/internal/domain-event` (kb\_-Bearer, von `hooks.server.ts` als API-Key-Route behandelt).

**Minimaler Payload — KEIN Modell vom Caller:**

```jsonc
{ "type": "document.created", "documentId": "<uuid>" }
```

Der Caller schickt **nur Typ + ID**, NIE das `model`/`body`. Der Handler **lädt das Dokument frisch
aus der DB** und baut das Webhook-Modell selbst (`buildDocumentModel`). Damit kann ein Angreifer
keine beliebigen Webhook-Payloads injizieren.

**Unabhängige Re-Autorisierung (fail-closed, E5-Muster aus body-command):**

1. Bearer `kb_` gültig + **MCP-enabled** fürs Team (`isMcpEnabled`).
2. **Write-Scope** (ein Event ist die Folge einer Mutation).
3. Dokument existiert **im Team des Keys** (Mandantentrennung) — sonst 404.
4. **Per-Resource-Zugriff**: `serviceActorForApiKey` + accessMap (`resolveDocumentAccess` → `canWrite`)
   bzw. die Owner-Capabilities — der Caller muss das Dokument tatsächlich schreiben dürfen.
5. Erst dann: Dokument frisch laden, Modell bauen, **im App-Prozess** `bus.emit`.

**Event-Typen-Allowlist:** nur die für MCP relevanten (`document.created`, `document.published`,
`document.deleted`, `document.updated.debounced`, ggf. Tag-bezogen). Keine beliebigen Typen.

## 4. Threat Model

| Bedrohung                                  | Mitigation                                                                                                                                                            |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payload-Injection in Webhooks              | Caller sendet nur `{type, documentId}`; Modell wird serverseitig aus der DB gebaut.                                                                                   |
| Events für fremde/teamfremde Docs auslösen | teamId-Filter (404) + per-Resource accessMap/Capability-Check.                                                                                                        |
| Webhook-Spam (Event-Flut)                  | Eigener Rate-Limit-Bucket für die interne RPC (wie `/api/v1`); `document.updated.debounced` coalesct ohnehin.                                                         |
| Event ohne echte Mutation faken            | Re-Autorisierung begrenzt auf schreibbare Docs; Effekt = Webhook für ein existierendes, beschreibbares Doc — geringes Schadenspotenzial, aber Rate-Limit + Audit-Log. |
| Doppel-Feuern bei RPC-Retry                | Webhook-Delivery ist ohnehin at-least-once (idempotent beim Empfänger); akzeptiert + dokumentiert.                                                                    |
| Secrets/PII im RPC-Log                     | nur IDs loggen (Projekt-Datenschutz).                                                                                                                                 |

## 5. Umsetzungsplan (gated)

1. **Emitter-Abstraktion:** `McpDomainEventEmitter`-Interface + In-Process-Impl (`bus.emit`) +
   Remote-Impl (RPC-POST). Injektion via `createMcpServer`-Opts (Default in-process).
2. **RPC-Endpoint** `/api/internal/domain-event` mit dem Sicherheitsmodell aus §3 (+ eigener
   Rate-Limit-Bucket, Audit-Log, Event-Typ-Allowlist). Deny-Matrix-Tests (kein Key 401, MCP off
   403, kein write-scope 403, teamfremd 404, nicht-schreibbar 403, unbekannter Typ 400).
3. **MCP-Tools umstellen:** `create_document`/`copy_document`/`quick_capture`/publish/delete/tags
   rufen `ctx.emitDomainEvent` statt `emitDocument*` direkt. HTTP-MCP-Verhalten unverändert.
4. **stdio-Entry:** Remote-Emitter wenn `ORIMORA_API_URL`, sonst No-op (fail-loud bleibt).
5. Tests: RPC-Deny-Matrix + Remote-Emitter-Request-Form; Verifikation, dass HTTP-MCP weiter direkt
   emittiert.

## 6. Offene Fragen / Scope

- Deckt **nicht** E-2 (emit→enqueue-Verlustfenster) ab — separat.
- `collection.*`-Events über MCP: nur falls MCP Collections mutiert (aktuell prüfen; sonst raus
  aus der Allowlist).
- Alternativ-Minimalvariante, falls der RPC zu schwer erscheint: stdio-MCP bei aktivem
  `ORIMORA_API_URL` die paar Nicht-Body-Mutationen **komplett** über bestehende v1-Endpunkte
  fahren (die im App-Prozess laufen + dort emittieren) statt einen neuen Event-RPC zu bauen.
  Trade-off: weniger neue Fläche, aber zwei Schreibpfade je Tool. **Zur Diskussion.**

> Vor Umsetzung: Review dieses Docs + Sign-off (sicherheitssensibel, `security:`-Label).
