# Fokussiertes Qualitäts- & Sicherheitsaudit: Body-Write-Pfad + API-Key-Auth-Unify + Attachment-Authz

- **Datum:** 2026-06-28
- **Typ:** Fokussiertes Audit (Security **und** Code-Qualität) der frisch ausgelieferten Fläche. Rein lesend — keine Code-Änderungen ohne Freigabe.
- **Scope:** Der Diff `afe2622..80c5876` (das heutige Release auf `main`) + direkt berührte Nachbarn: Body-Command-Port & Projektion (`collaboration/document-body-service.ts`, `body-projection.ts`, `hocuspocus.ts`, `collab-state.ts`), `services/documents.ts` (`persistContent`/`recordContentUpdate`/`saveDocumentContent`), Model-A-Auth (`api-helpers.ts`, `policies/index.ts`, `services/access-control.ts` `serviceActorForApiKey`), MCP-Seam (`mcp/body-service.ts`, `server.ts`, `brain-tools.ts`), Routen (`routes/api/v1/*`, `routes/api/internal/body-command/+server.ts`, `routes/api/attachments.upload/+server.ts`), `hooks.server.ts`, `auth/bearer-auth-gate.ts`.
- **Severity-Taxonomie:** HIGH / MEDIUM / LOW / INFORMATIONAL. Finding-IDs sind **innerhalb dieses Dokuments** stabil. Das Folder-Share-Review-Finding **M-1** (Draft-Leak via `collections.export`) ist ein eigenes Doc (`audit/2026-06-28-folder-share-scim-token-review.md`, bereits gefixt) und wird hier nur referenziert.

## Gesamtbild

**Keine HIGH-Findings.** Die sicherheitskritischen Kernpfade (Zwei-Ebenen-Autorisierung, Re-Authorisierung am internen RPC, Größen-/Schema-Guards, Single-Body-Owner) sind sauber und am Code verifiziert. Offen sind ein **operationales** Thema (das fehlende E7-Sicherheitsventil für den bereits ausgelieferten Breaking Change), ein **Monolith** (`documents.ts`), eine **nicht-atomare Dual-Flush**-Kante und mehrere kleinere Punkte. Empfohlene Reihenfolge: **M-2 → L-2 → M-1 → L-1 → Rest**.

---

## Verifiziert solide (bewusst festgehalten)

- **Zwei-Ebenen-Auth durchgängig konsistent (Model A):** `requireApiOrCapability` erzwingt Scope **und** Capability via `actorCan(actor, …)`, und gibt den aufgelösten `ServiceActor` zurück, sodass der Service dieselbe Identität für die Resource-ACL nutzt (`api-helpers.ts:136-164`). `serviceActorForApiKey` lädt die **aktuellen** Owner-Capabilities (`access-control.ts:145-160`). L-4 erfüllt.
- **Owner-Aktiv-Gate upstream:** `resolveApiKeyAuth` lehnt suspendierte (`!user.suspendedAt`) und verwaiste Keys ab (`bearer-auth-gate.ts:81-100`) — der Actor-Loader läuft nur für aktive Owner.
- **Internes RPC re-autorisiert unabhängig:** `/api/internal/body-command` prüft `!apiKey` → 401, `publishedOnly` → 403 (explizit), `isMcpEnabled`, `write`-Scope, accessMap-`canWrite` **und** die Resource-ACL im Port — vertraut dem Caller nie (`internal/body-command/+server.ts:48-88`).
- **Untrusted JSON sicher:** `schema.nodeFromJSON` ist in try/catch → `ValidationError` (→ 422 statt 500) gewrappt (`document-body-service.ts:134-141`).
- **Größen-Guards vorhanden:** `persistYState` deckelt den CRDT-State (`body-projection.ts:46-47`), die RPC-Schemas deckeln `markdown` (2 MB) und `heading` (2 KB) (`internal/body-command/+server.ts:44-46`) — M-2 (große Felder am Schema begrenzt) erfüllt.
- **Kein Connection-Leak:** `openDirectConnection` wird im `finally` via `conn.disconnect()` geschlossen (`document-body-service.ts:212-214`).
- **Saubere SoC:** `persistContent` lebt in der documents-Domäne (collaboration → services, nicht umgekehrt; bewusst dokumentiert in `body-projection.ts:5-8`); `recordContentUpdate` ist metadata-only (Revision + Snapshot + Backlinks), `persistContent` ist der einzige Content-Writer.
- **stdio öffnet kein zweites Hocuspocus:** `createRemoteBodyService` leitet per HTTP an den In-Process-Port weiter und ignoriert den Caller-`actor` bewusst (`mcp/body-service.ts:199-244`).

---

## Findings

### MEDIUM

#### M-AUDIT-2 — Kein Ownership-Transfer-Ventil für den ausgelieferten Auth-Breaking-Change

**Severity:** MEDIUM · **Status:** Open (geplant als E7) · **Kategorie:** Security/Operations

Das Release hat den Breaking Change ausgeliefert: ein write-scoped API-Key, dessen Owner die nötige Capability verliert, gibt jetzt **403** (`api-helpers.ts:160-162`, dokumentiert im CHANGELOG). Der geplante Ausweg — ein auditierter, double-opt-in **Ownership-Transfer (E7)** — ist **noch nicht implementiert**. Damit ist der einzige Recovery-Pfad heute „dem Owner die Capability neu geben", was bei Service-/Integrations-Keys (Obsidian, n8n) unpraktikabel sein kann und im schlimmsten Fall eine laufende Integration ohne Self-Service bricht.

**Empfehlung:** E7 als eigene PR umsetzen (double-opt-in Handover, auditiert), wie in `audit/2026-06-27-mcp-collab-write-yjs-design.md` §13 (E6/E7) vorgesehen. Bis dahin im Operator-/Beta-Doc den Recovery-Schritt explizit nennen.

#### M-AUDIT-1 — `services/documents.ts` ist ein Monolith (≈2247 Zeilen) und wächst weiter

**Severity:** MEDIUM · **Status:** ✅ Behoben — 1. Schnitt (2026-06-28) · **Kategorie:** Qualität/Wartbarkeit

`services/documents.ts` ist mit Abstand die größte Service-Datei (file-size-Baseline: 2247) und hatte durch diese Arbeit weiter zugenommen (Extraktion von `recordContentUpdate`, Einzug von `persistContent`).

**Fix (1. Schnitt):** Die Revisions-Historie (`deleteRevision`, `listRevisions`, `getDocumentRevisionDiff`, `restoreDocumentFromRevision` + `RevisionDiffMeta`/`RevisionDiffView`) → neues `services/document-revisions.ts`; aus `documents.ts` re-exportiert (verhaltensneutral, **null** Importer-Änderung). Der geteilte Authz-Helfer `requireDestructiveCapability` wanderte nach `access-control.ts` (Authz-Modul, kein Zyklus). `documents.ts` **2247 → 2004** (−243), Baseline neu geseedet. Voller Test-Lauf grün (1974). Weitere Schnitte (Content-Write-Pfad: `persistContent`/`recordContentUpdate`/Snapshot/Backlink) möglich, aber stärker mit dem Port gekoppelt → späterer eigener Schritt.

### LOW

#### L-AUDIT-1 — Dual-Flush nicht atomar über die zwei Stores (Partial-Apply bei Fehler)

**Severity:** LOW · **Status:** Open · **Kategorie:** Konsistenz

In `applyBodyCommand` committet `persistYState(db, …)` den CRDT-State **vor** der separaten `db.transaction(persistContent + recordContentUpdate)` (`document-body-service.ts:195-211`). Schlägt die zweite Transaktion fehl, ist der CRDT-State bereits persistiert, `documents.content` aber alt — und der Aufrufer bekommt einen Fehler zurück, obwohl die Änderung im CRDT (der Wahrheit) gelandet ist. Auf einem collab-Doc würde der Editor die „fehlgeschlagene" Änderung dann trotzdem zeigen. Selbstheilend über den Store-Mirror, seltenes Fenster — daher LOW, aber dokumentationswürdig.

**Empfehlung:** Entweder das Restrisiko explizit dokumentieren (analog T1), oder die Reihenfolge so wählen/abkapseln, dass ein Content-Tx-Fehler den CRDT-Write nicht „verwaisen" lässt (z. B. Content zuerst best-effort projizieren, oder einen kompensierenden Re-Project-Trigger). Bei der Option-C-Überarbeitung des Save-Pfads ohnehin mitlösen.

#### L-AUDIT-2 — `publishedOnly`-Invariant dezentral erzwungen (kein zentrales Choke-Point)

**Severity:** LOW · **Status:** ✅ Behoben (2026-06-28) · **Kategorie:** Security-Architektur

**Fix:** Zentraler Helper `publishedOnlyConditions(publishedOnly)` in `access-control.ts` (Single-Source der SQL-Bedingung, genutzt von `canReadAttachment` + dem collection-zip-Export) **plus** ein blockierendes Gate `lint:published-only` (`scripts/check-published-only-readers.mjs` + Allow-List + Test), das content-zurückgebende, API-Key-erreichbare v1-Reader ohne `publishedOnly`-Filter flaggt — verhindert die M-1-Wiederkehr.

Der `publishedOnly`-Filter für Folder-Share-Tokens ist über einzelne Handler verteilt (`v1/documents` list/[id], `canReadAttachment`, jetzt `collections.export`). Genau dieses Muster hat den Draft-Leak **M-1** (Folder-Share-Review, bereits gefixt) verursacht: eine neue content-zurückgebende Lese-Fläche muss den Filter manuell wieder anwenden, sonst entsteht ein neuer Leak. Es gibt — anders als bei Soft-Delete (`lint:soft-delete`) — kein Gate, das das erzwingt.

**Empfehlung:** Ein zentraler Read-Predicate analog `buildDocumentReadAccessPredicate`, der `publishedOnly` mitführt, **plus** ein `lint:published-only`-Gate (versionierte Allow-Liste), das content-zurückgebende v1-Lesepfade ohne den Filter blockt.

#### L-AUDIT-3 — Internes RPC liest das Dokument doppelt

**Severity:** LOW · **Status:** Open · **Kategorie:** Qualität/Performance

`/api/internal/body-command` ruft `findDocument` (`+server.ts:72`) und `applyBodyCommand` macht intern nochmal ein `select` auf dieselbe Zeile (`document-body-service.ts:162-171`) — zwei Doc-Reads pro Write. Funktional korrekt (der erste deckt die accessMap-Prüfung, der zweite den Port), aber vermeidbare Redundanz.

**Empfehlung:** Den bereits geladenen Row in den Port reichen oder die accessMap-Prüfung auf den Port-Read stützen. Niedrige Priorität.

### INFORMATIONAL

- **I-1 — RPC-Happy-Path nicht integrationsgetestet.** Der Erfolgspfad von `/api/internal/body-command` (ok + Event-Fan-out) ist nur über die injizierten Port-Tests + Deny-Matrix abgedeckt, nicht end-to-end (dokumentierte Harness-Grenze, da `openDirectConnection` das Prozess-Singleton nutzt). Coverage-Lücke, kein Defekt.
- **I-2 — `createRemoteBodyService` nutzt blankes `fetch`.** Kein `safeOutboundFetch` (`mcp/body-service.ts:207`). Akzeptabel: die Ziel-URL ist Operator-Config (`ORIMORA_API_URL`) im separaten stdio-CLI-Prozess, nicht user-steuerbar → die SSRF-Regel (user-konfigurierbare URLs) greift nicht. Festgehalten zur Klarheit.
- **I-3 — Owner-Aktiv-Gate prüft `suspendedAt`, nicht `deletedAt`.** `bearer-auth-gate.ts:81` lehnt suspendierte Owner ab; ein evtl. nur soft-gelöschter (aber nicht suspendierter) Owner sollte über den Account-Löschpfad ebenfalls abgedeckt sein — **zu verifizieren**, dass `account-deletion.ts` Keys widerruft bzw. den Owner suspendiert.
- **I-4 — `applyBodyCommand` autorisiert Body-Edits mit der Capability `document.create`** (`document-body-service.ts:158-160`). Semantisch leicht schief (Bearbeiten nutzt die Create-Capability), aber konsistent mit dem bestehenden Write-Modell. Nur benennen, kein Fix nötig.

---

## Empfohlene Reihenfolge

1. **M-AUDIT-2 (E7)** — fällt mit dem ohnehin geplanten Ownership-Transfer zusammen; schließt die Recovery-Lücke des Live-Breaking-Change.
2. **L-AUDIT-2 (zentrales `publishedOnly`-Gate)** — verhindert die Wiederkehr von M-1; kleiner, hoher Schutzwert.
3. **M-AUDIT-1 (`documents.ts` splitten)** — eigener verhaltensneutraler Refactor.
4. **L-AUDIT-1 (Dual-Flush)** — in die Option-C-Save-Pfad-Überarbeitung integrieren.
5. **L-AUDIT-3 / I-1 / I-3** — Aufräum-/Verifikations-Punkte bei Gelegenheit.
