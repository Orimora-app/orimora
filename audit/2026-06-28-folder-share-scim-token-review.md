# Token-Klassen-Review: Folder-Share- & SCIM-Tokens

- **Datum:** 2026-06-28
- **Typ:** Sicherheits-Review (read-only Bestandsaufnahme + ein Fix)
- **Anlass:** Bei der API-Key-Vereinheitlichung auf Model A (`audit/2026-06-27-mcp-collab-write-yjs-design.md`,
  §13) wurden zwei Credential-Klassen bewusst **nicht** angefasst und als „später zu prüfen" markiert:
  Folder-Share-Tokens (`kb_` mit `publishedOnly`) und SCIM-Tokens (`scim_`). Dieser Review holt das nach.
- **Ergebnis:** SCIM sauber isoliert. Folder-Share überwiegend kohärent, **ein** konkreter Draft-Leak
  (M-1) gefunden und gefixt.

---

## Scope

Geprüft wurde, ob die beiden Credential-Klassen **kohärent** und **fail-closed** autorisieren, mit Fokus auf:
analog zum kurz zuvor gefixten `attachments.upload`-Befund — eine Lese-/Published-Credential, die auf einer
Fläche landet, welche ihren Invariant (read-only bzw. published-only) **vergisst**.

---

## A. Folder-Share-Tokens (`kb_` mit `publishedOnly`)

**Konstruktion** (`services/folder-connections.ts:96-109`): immer `['read']`-Scope, `restrictedMode: true`,
`publishedOnly: true`, per `setCollectionScopes` auf **genau eine** Collection (read) gescoped. Kein
öffentlicher Pfad setzt `publishedOnly` außer `createFolderShare` — kein Setup-Fehler-Risiko.

**Erreichbare Flächen** (`hooks.server.ts` `isApiKeyRoute`): `/api/v1/*`, `/api/internal/body-command`,
`/api/attachments.upload`, `/uploads/attachments/*`.

### Schreib-Flächen — SICHER

Alle v1-Mutationen (documents POST/PATCH/DELETE, restore, collections POST, tags POST), `attachments.upload`
und `internal/body-command` werden zuverlässig geblockt: das Token hat nur `read`-Scope → der write-Scope-Gate
(`hasScope` / `requireApiOrCapability scope: 'write'`) greift. `internal/body-command` lehnt `publishedOnly`
zusätzlich **explizit** ab (Defense-in-depth).

### Lese-Flächen — SICHER (nach M-1-Fix)

- `GET /api/v1/documents` (list): `publishStatus = apiKey?.publishedOnly ? 'published' : …`
  (`documents/+server.ts:89`); **`countDocuments` nutzt denselben `publishStatus`** → kein Count-Leak.
- `GET /api/v1/documents/[id]`: Entwurf → 404 ohne Existenz-Leak (`documents/[id]/+server.ts:65`).
- `GET /uploads/attachments/[teamId]/[filename]`: content-basiert, `publishedOnly` ⇒
  `isNotNull(documents.publishedAt)` (`access-control.ts:539`), access-map-gefiltert.
- `GET /api/v1/collections` + `/[id]`: liefern nur Collection-**Metadaten** (kein Dokument-Inhalt),
  `restrictedMode` per access-map gefiltert.

### 🟠 M-1 (MEDIUM–HIGH) — Draft-Leak über `GET /api/v1/collections.export` — **GEFIXT**

`collections.export/+server.ts` prüfte read-Scope + accessMap + Collection-ACL, **ignorierte aber
`publishedOnly`**. Die ZIP-Builder (`collection-zip.ts` `buildCollectionMarkdownZip` /
`buildCollectionHtmlZip`) selektierten Dokumente nur nach `teamId/collectionId/deletedAt/archivedAt` —
**ohne `publishedAt`-Filter**. Ein Folder-Share-Token (genau das Credential, das nur Veröffentlichtes
sehen soll) konnte damit per `GET /api/v1/collections.export?id=<freigegebeneCollection>` ein ZIP mit dem
**vollen Inhalt aller Dokumente inkl. unveröffentlichter Entwürfe** ziehen. Direkt analog zum
`attachments.upload`-Befund. Team-/Collection-scoped, kein Cross-Team — daher MEDIUM–HIGH, nicht HIGH.

**Fix:** `buildCollection{Markdown,Html}Zip` nehmen `opts.publishedOnly` (default `false` → Cookie-/
System-Backup-Aufrufer unverändert); bei `true` wird `isNotNull(documents.publishedAt)` ergänzt. Die
v1-Route reicht `apiKey?.publishedOnly ?? false` durch. Tests pinnen beide Formate + das Default-Verhalten
(`collection-zip.collection-export.test.ts`, „publishedOnly filter (M-1)").

## B. SCIM-Tokens (`scim_`)

**SICHER + ISOLIERT.** Das Hook-Gate (`hooks.server.ts`) löst `Bearer scim_` **nur** auf, wenn der Pfad mit
`/scim/v2` beginnt, und setzt ausschließlich `locals.scimToken` — nie `locals.user`/`locals.apiKey`. Damit
ist keine Nicht-SCIM-Fläche erreichbar. Innerhalb `/scim/v2/*` ist alles strikt `auth.teamId`-scoped
(kein Cross-Team), die Token-Struktur (`{ id, teamId }`) trägt bewusst weder Scope noch Capability.

---

## C. Gesamturteil

Beide Credential-Typen sind als eigene Klassen sauber isoliert. Einziger materieller Befund war M-1
(Draft-Leak über den v1-Collection-Export), gefunden + gefixt. SCIM unverändert sicher.

## D. Latentes Risiko (INFORMATIONAL, kein Fix in diesem Review)

Der `publishedOnly`-Invariant ist **dezentral** über die einzelnen Lese-Handler verteilt
(`documents` list/single, `canReadAttachment`, jetzt `collections.export`) — es gibt **kein** zentrales
Choke-Point oder Lint-Gate wie bei Soft-Delete (`lint:soft-delete`). Eine neue v1-Lese-Fläche, die
Dokument-Inhalt zurückgibt, muss den Filter erneut manuell anwenden; vergisst sie ihn, entsteht ein neuer
Leak (exakt M-1). Kandidat für ein künftiges Gate / einen zentralen Read-Predicate analog zu
`buildDocumentReadAccessPredicate`. Notiert, nicht im Scope dieses Reviews.
