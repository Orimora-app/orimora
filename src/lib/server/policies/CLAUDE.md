# Autorisierung — Capabilities & Resource-ACL

> Gilt für `src/lib/server/policies/**` und für **jeden** Endpunkt/Service, der auf
> team-eigene Ressourcen zugreift. Das ist die wichtigste Sicherheitsregel des Projekts:
> Broken Access Control / IDOR war die größte Findings-Klasse im Audit (H-1…H-4,
> L-4, L-5). Quelle: `policies/index.ts`, `policies/capabilities.ts`,
> `services/access-control.ts`.

## Zwei-Ebenen-Modell

Autorisierung besteht **immer** aus zwei Fragen, die beide beantwortet sein müssen:

1. **Capability** — „Darf diese Rolle die Aktion grundsätzlich?" → `can(user, capability)`
   gegen die Union der Gruppen-Capabilities des Users.
2. **Resource-Permission** — „Darf der User es auf _dieser_ Ressource?" → effektive
   Permission (`read` / `read_write` / `admin`) auf genau diesem Dokument/Collection/Tag.

Capability ohne Resource-Check ist ein IDOR. Resource-Check ohne Capability ist Rechte-
Eskalation. **Nie nur eines von beiden.**

## Capabilities (`capabilities.ts`)

- Capabilities sind unveränderliche String-Konstanten in `CAPABILITIES` (z. B.
  `document.create`, `collection.delete_any`, `settings.audit`, `ai.use`).
- Gespeichert pro Gruppe in `group_capabilities`; **effektive** Capabilities = Union aller
  Gruppen, in denen der User ist.
- **Neue Capability hinzufügen:** Konstante in `CAPABILITIES` ergänzen **und**
  `SYSTEM_GROUP_CAPABILITIES` aktualisieren (Bootstrap weist sie den System-Gruppen
  Admins/Editors/Members/Viewers zu). Sonst bekommt keine Gruppe sie.
- Neue Capability **muss** außerdem in `policies/index.ts` kategorisiert werden — entweder
  in `RESOURCE_LEVEL_FREE` _oder_ als Switch-Arm in `canOnResource`. Fehlt die Kategorie,
  bricht der TypeScript-Build über `assertNever` ab (gewollt).
- **DB-CHECK-Constraint mitziehen (sonst 500 beim Login):** `group_capabilities` hat einen
  CHECK-Constraint mit einer **hart kodierten** Capability-Liste (Migration `0066`, zuletzt
  `0080`). Der deklarative `check()` in `db/schema/groups.ts` ist aus `CAPABILITIES` generiert,
  der **DB-Constraint nicht** — eine neue Capability braucht eine **eigene Migration**, die den
  Constraint droppt + mit der vollständigen aktuellen Liste neu anlegt. Ohne sie scheitert
  `bootstrapSystemGroups` beim ersten Login an einer 23514-Verletzung. Der Regressionstest
  `capabilities-db-constraint.test.ts` schlägt fehl, bis die Migration existiert.

## Der Check (`policies/index.ts`)

```typescript
// Globale Aktion (kein Ressourcenbezug) — z. B. "darf Backups auslösen"
if (!can(user, 'settings.backup')) error(403);

// Ressourcen-Aktion — Capability UND effektive Permission auf der Ressource
const resource = { type: 'document', effectivePermission, isOwner };
if (!can(user, 'document.delete_any', resource)) error(403);

assertCan(user, capability, resource); // wirft "Forbidden" statt bool
```

- `user` ist ein `CapabilityUser` (`{ isSystemAdmin, capabilities: Set }`), gebaut via
  `toCapabilityUser(sessionUser, locals.capabilities)`. Die Capabilities werden **einmal
  pro Request** im Server-Hook geladen und in `locals.capabilities` gecacht — nie pro Aufruf
  neu aus der DB ziehen.
- **System-Admin** (`isSystemAdmin`) umgeht alle Capability-Checks (`can` → `true`).
- **`isSystemAdmin()`-Convenience nur** wenn du wirklich den Admin-Status _selbst_ brauchst —
  ansonsten immer `can()` mit konkreter Capability.

### Resource-Level-FREE vs. Resource-Aware

- **FREE** (`RESOURCE_LEVEL_FREE`): Capability allein entscheidet, `effectivePermission` ist
  nur informativ (z. B. `collection.create`, alle `settings.*`, `developer.*`, `ai.use`).
- **Aware** (alles andere): braucht zusätzlich die passende Permission-Stufe —
  `document.create`/`tag.use`/`tag.create`/`template.create` → `read_write`|`admin`;
  `*.delete_any`/`*.manage`/`*.manage_permissions` → `admin`.

### Fail-closed (nicht verhandelbar)

- Resource-aware Capability **ohne** `effectivePermission` → **`false`** (F-02-013: war
  früher fail-open, das war der Bug). Kein impliziter Default-Zugriff.
- **Owner-Edge-Case** (ADR 0003): Der Ressourcen-Owner behält Schreibzugriff auf eigene
  Ressourcen, selbst wenn er sich per ACL `read_only` gesetzt hat — er kann sich nicht selbst
  aussperren. Ausnahmen: `collection.delete_any`, `tag.manage_permissions`.

## Service-Layer ist Pflicht (`services/access-control.ts`)

Endpunkte rufen **nicht** roh `can()` mit selbst zusammengebauten Permissions auf. Sie gehen
über die Access-Control-Services, die DB-Lookup + Capability + Resource-Permission kombinieren:

- `assertResourceAccess(actor, spec, requiredLevel)` — wirft typisiert
  (`NOT_FOUND` | `NO_PERMISSION` | `NO_CAPABILITY`). `NOT_FOUND` statt `403`, damit
  Existenz nicht enumerierbar wird.
- `assertDocumentReadable(...)` / `canReadDocument(...)` / `canAccessCollection(...)` für
  Lesepfade inkl. Restricted-Collection-Semantik.
- `filterReadableResources(...)` / `buildDocumentReadAccessPredicate(...)` für **Listen**.

### Die goldene Regel gegen IDOR

**Jeder lesende UND jeder listende Pfad filtert über die Policy — nie nur über die ID.**

- Direkter Abruf per ID (`GET …/:id`): vor Rückgabe `assertDocumentReadable` o. Ä. — nicht
  davon ausgehen, dass „wer die ID hat, darf lesen" (H-1).
- Listen/Queries: den Access-Predicate in die SQL-`WHERE` einbauen
  (`buildDocumentReadAccessPredicate`), **nicht** erst alle Zeilen laden und nachträglich im
  Code filtern — sonst leaken Restricted-Collection-Dokumente über Count/Pagination (H-2).
- Metadaten-Mutation, Archivieren, Move, Share-Erstellung zählen als Zugriff auf **beide**
  betroffenen Ressourcen — Quell- **und** Ziel-Collection prüfen (H-3, H-4, L-5).

## API-Key-Scope

API-Key-Caller dürfen nie mehr können als der ausstellende User. Collection-Scopes eines
Keys **schränken ein**, erweitern nie (L-4) — der Scope wird _zusätzlich_ zur User-Permission
geprüft, nicht statt ihr.

- **Was ein Key erreicht, beantwortet allein `services/api-key-reach.ts`** (`loadReach`, im
  MCP-Server `reachOf` mit der gecachten Zugriffsliste). Ein `Reach` prüft immer beides: die
  Freigaben des Keys **und** das Recht des Besitzers. Routen und MCP-Werkzeuge fragen
  `reach.canReadDocument` / `canWriteDocument` / `canReadCollection` / `canWriteCollection`,
  Listen laufen durch `reach.listed((access) => …)` (der Besitzerfilter landet so im SQL),
  Sammlungen durch `reach.collections()`. Für Sitzungen ohne Key gilt dasselbe Objekt mit
  `null` als Zugriffsliste. Die Zugriffsliste direkt zu lesen ist gesperrt
  (`lint:api-key-boundary`): wer nur sie prüft, öffnet eingeschränkte Sammlungen (AK-H-1,
  `audit/2026-12-11-api-key-owner-acl-audit.md`).
- Ein auf Sammlungen begrenzter Key (`reach.limitedToCollections`) legt nichts außerhalb an:
  keine neue Sammlung, kein Dokument ohne Sammlung (AK-L-6).
- Was ein Aussteller einem Key geben darf, entscheidet allein `services/api-key-grants.ts`.
- **Keys werden nur über `services/api-key-management.ts` angelegt, widerrufen oder geändert.**
  Der Dienst wendet für jeden Fall dieselben Regeln an: Capability `developer.api_key`, eigener
  nicht widerrufener Key, Freigabe-Tokens (`publishedOnly`) sind nicht editierbar, Grant-Regel,
  MCP-Cache leeren, Audit-Eintrag. Die rohen Schreibfunktionen in `api-keys.ts` und
  `api-key-access.ts` sind außerhalb des Dienstes gesperrt (`lint:api-key-boundary`, blockierend).
- Die erneute Bestätigung (Step-up) ist Sache der Transport-Schicht: JSON-Routen holen den
  Kontext über `requireKeyManagementContext` (`api-key-http.ts`), Form-Actions über
  `stepUpChallenge`. Alles, was einen Key anlegt oder seine Reichweite ändert, verlangt sie;
  Widerrufen nicht.
- Pflicht-Test für neue Key-Pfade: der Fall „ausgeschlossenes Mitglied, Key mit allen Scopes
  ohne Einschränkung“ (`v1/documents/owner-access.test.ts`, `mcp/mcp-owner-access.test.ts`);
  die Entscheidung selbst ist in `services/api-key-reach.test.ts` abgedeckt.

## Tests

ACL-Pfade sind **Pflicht-Tests** (Audit M-6). Für jeden geschützten Endpunkt mindestens:
erlaubter Zugriff, fehlende Capability, fehlende Resource-Permission, Restricted-Collection-
Leak (direkt-per-ID **und** über die Liste), Owner-Edge-Case. Siehe `policies/index.test.ts`,
`services/access-control.test.ts` als Referenz.
