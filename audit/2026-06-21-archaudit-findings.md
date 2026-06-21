# archaudit-Befunde — Orimora

- **Datum:** 2026-06-21
- **Branch:** `dev`
- **Werkzeug:** `archaudit` — target-agnostischer Architektur-Scan, zwei Stufen: Tier 1 deterministisch (exakte Fakten), Tier 2 heuristisch (Review-Hinweise).
- **Methodik:** Tier-1-Funde sind exakte lexikalische Fakten (keine Triage nötig). Die 119 Tier-2-Funde wurden per 75-Agenten-Workflow gegen den echten Code triagiert, **jeder als `real` markierte Fund adversarial gegengeprüft** (Refutationsversuch). Ergebnis: **15 real, 104 widerlegt, 0 uncertain**. Die Widerlegungsgründe aller 104 stehen vollständig im Anhang (§4) — dieses Dokument ist autark.
- **Schwester-Dokument:** `audit/2026-06-18-antipattern-inventory.md` nannte das Soft-Delete-Thema auf Datei-Ebene; dies ist der verifizierte Statement-Level-Nachfolger.

> **Kalibrierung:** Alle 60 Tenant-Isolation-Funde waren Fehlalarme (Scoping via Variablen-WHERE, Permission-Join, globale Lookups) — die Tenant-Disziplin ist gut. Echtes Risiko liegt ausschließlich beim Soft-Delete-Filter.

---

## 0. Gesamtbild

| Achse                               | Befund                                                                                            | Bewertung                                                                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Soft-Delete-Lecks** (verifiziert) | **15 echte** Reads ohne `isNull(deletedAt)` — 11× `collections`, 4× `documents`. 8 MEDIUM, 7 LOW. | ✅ **BEHOBEN 2026-06-21** (Filter ergänzt + Gate auf `collections` erweitert; Severity rekalibriert, kein Cross-Tenant — Details §1). |
| **Tenant-Isolation**                | 60 Funde, **0 echt** (alle widerlegt, §4.1).                                                      | **Sauber.** Keine Aktion.                                                                                                             |
| **Monolithen** (Tier 1)             | **60 Dateien >500 Zeilen** + **15 God-Module**.                                                   | **Wartbarkeit.** Bestand, per Ratchet gedeckelt.                                                                                      |
| **Config-Streuung** (Tier 1)        | **8× `process.env`** außerhalb Config-Modul.                                                      | **Niedrig.** Meist Entry-Points.                                                                                                      |

---

## 1. Soft-Delete-Lecks (15, verifiziert) — Fix-Liste

Muster: Read auf eine soft-delete-fähige Tabelle ohne `isNull(<table>.deletedAt)`. Remediation durchweg: `deletedAt`-Filter ergänzen (bzw. `includeDeleted` bewusst opt-in). IDs stabil — beim Fix erhalten.

> ### ✅ STATUS 2026-06-21 — BEHOBEN
>
> Alle 15 wurden gegen den realen Code re-verifiziert und behoben. Kritische Rekalibrierung gegenüber der ursprünglichen Severity:
>
> - **Systemische Ursache adressiert:** `scripts/check-soft-delete-readers.mjs` ist jetzt auf **`collections`** erweitert (vorher nur `documents`) → CI fängt künftige ungefilterte Collection-Reader. Das war der eigentliche Root-Cause aller 11 Collection-Funde.
> - **Per-Query-Fix (`isNull(deletedAt)` ergänzt):** SDL-17, SDL-18, SDL-23, SDL-28, SDL-31 (SELECT+UPDATE), SDL-32, SDL-37, SDL-38, SDL-39, SDL-43, SDL-48, SDL-51, SDL-53, SDL-20. Zusätzlich als Defense-in-Depth (waren in §4 widerlegt, aber Gate-relevant): SDL-15/16 (collection-permissions), SDL-46 (push-endpoints).
> - **SDL-9** (access-control `loadResourceOwnerInfosBulk`, Collection-Zweig): **NICHT** in der lifecycle-agnostischen Permission-Schicht gefiltert (würde Restore brechen), sondern **am Caller neutralisiert** (SDL-17 filtert die Export-Collections upstream). `access-control.ts` bleibt allow-listed.
> - **Allow-Liste (by-design, kein Fix):** `access-control.ts` (lifecycle-agnostisch, Doku C3) + `backup.ts` (DR-Backup muss Trash mitnehmen, SDL-14) — beide jetzt auch für Collections begründet eingetragen.
> - **Severity-Realität:** Kein Fund war Cross-Tenant. Mehrere MEDIUMs waren überbewertet — SDL-31 war **inert** (Published-Lesepfade filtern bereits), SDL-43/53/39 sind by-design-äquivalent zu den allow-gelisteten Dokument-Existenz-Checks. Die korrekturwürdigen Kerne waren SDL-28/48 (Inhalt in Trash-Collection), SDL-9/17 (Export) und SDL-32 (Duplikat via API).
> - **Verifikation:** Soft-Delete-Gate grün (10 allow-listed), svelte-check 0 Errors, 183 Service-/Gate-Tests grün (inkl. Restore-/Export-/ACL-Pfade).

### SDL-9 — MEDIUM — `src/lib/server/services/access-control.ts:379`

loadResourceOwnerInfosBulk (line 377–382) queries `collections` scoped only by `inArray(collections.id, ...)` and `eq(collections.teamId, teamId)` without `isNull(collections.deletedAt)`, so soft-deleted collections appear as valid candidates in `filterReadableResources`.

### SDL-17 — MEDIUM — `src/lib/server/services/collection-zip.ts:326`

The `collections` query at lines 323-327 in `buildTeamExportZip` filters `teamId` and `archivedAt` but omits `isNull(collections.deletedAt)`, and the `collections` table has a `deletedAt` column (confirmed in schema), so soft-deleted collections would be included in the team export ZIP.

### SDL-18 — MEDIUM — `src/lib/server/services/collection-zip.ts:473`

The `collections` ownership lookup at lines 471-475 in `importCollectionFromZip` uses `eq(collections.id, collectionId)` and `eq(collections.teamId, teamId)` but lacks `isNull(collections.deletedAt)`, allowing imports into a soft-deleted collection to proceed past the 'Collection not found' guard.

### SDL-20 — MEDIUM — `src/lib/server/services/comments.ts:49`

The `documents` query at line 49–51 filters only by `id` and `teamId`; there is no `isNull(documents.deletedAt)` guard, and `assertDocumentReadable` (line 54) checks collection-level ACL only — it does not reject soft-deleted documents — so comments on a trashed document can be listed.

### SDL-31 — MEDIUM — `src/lib/server/services/documents.ts:1177`

Both the SELECT (line 1175-1179) and the UPDATE (line 1183-1186) in togglePublish lack isNull(documents.deletedAt), allowing publishedAt to be toggled on a soft-deleted (trashed) document.

### SDL-32 — MEDIUM — `src/lib/server/services/documents.ts:1211`

The source document SELECT in duplicateDocument (line 1209-1213) lacks isNull(documents.deletedAt), so a soft-deleted document can be duplicated by an actor who has (or had) access to it.

### SDL-43 — MEDIUM — `src/lib/server/services/permissions.ts:85`

resourceBelongsToTeam for collections (line 83-88) filters by collections.id + collections.teamId but omits isNull(collections.deletedAt), so a soft-deleted collection is treated as still belonging to the team and setPermission will proceed to upsert ACL rows for it.

### SDL-53 — MEDIUM — `src/routes/api/apiKeys.setCollectionScopes/+server.ts:39`

The query at lines 37-40 filters only on `collections.teamId` and `inArray(collections.id, ...)` but omits `isNull(collections.deletedAt)`, so soft-deleted collections pass the validation check and can have API-key scopes assigned to them.

### SDL-23 — LOW — `src/lib/server/services/dashboard.ts:43`

The collections count query at line 43 filters `isNull(collections.archivedAt)` but omits `isNull(collections.deletedAt)`, even though the collections schema (db/schema/collections.ts line 20) defines a `deletedAt` soft-delete column — so soft-deleted (trashed) collections are counted alongside live ones.

### SDL-28 — LOW — `src/lib/server/services/documents.ts:536`

The collections lookup inside createDocument's template path (line 534-543) filters by id + teamId but omits isNull(collections.deletedAt), allowing a template's defaultCollectionId to resolve to a soft-deleted collection.

### SDL-37 — LOW — `src/lib/server/services/documents.ts:1871`

The ancestor-traversal SELECT in getDocumentBreadcrumb (lines 1863-1873) lacks isNull(documents.deletedAt), so soft-deleted intermediate parent documents have their titles exposed in the breadcrumb.

### SDL-38 — LOW — `src/lib/server/services/documents.ts:1910`

The collection crumb SELECT (lines 1908-1912) lacks isNull(collections.deletedAt), so a soft-deleted collection's name can appear in the breadcrumb.

### SDL-39 — LOW — `src/lib/server/services/folder-connections.ts:83`

The query at lines 81-85 selects from `collections` filtering only on `collections.id` and `collections.teamId`, with no `isNull(collections.deletedAt)` guard — and `assertResourceAccess` (called before) also omits this filter in `loadResourceOwnerInfo` for collections — so a soft-deleted collection would pass both checks and allow a folder share to be created against it.

### SDL-48 — LOW — `src/lib/server/services/templates.ts:65`

The query at lines 63-68 reads from `collections` (which has `deletedAt`) using only `eq(collections.id, ...) AND eq(collections.teamId, ...)`, omitting `isNull(collections.deletedAt)` — meaning a soft-deleted collection passes validation and can be stored as a template's `defaultCollectionId`; every other collection read in `collections.ts` consistently applies the `deletedAt` filter.

### SDL-51 — LOW — `src/routes/(app)/search/+page.server.ts:37`

The query on `collections` at lines 35-39 only applies `eq(collections.teamId, teamId)` in its `.where()` clause; the `collections` table has a `deletedAt` column (schema line 20) and there is no `isNull(collections.deletedAt)` filter, so soft-deleted collections are included in the search page's collection filter list.

---

## 2. Monolithen (Tier 1, deterministisch)

Exakte Fakten, keine Triage. Bereits im `scripts/file-size-baseline.json`-Ratchet eingefroren (dürfen nur schrumpfen).

### 60 Dateien > 500 Zeilen — Top 15

| Zeilen | Datei                                                       |
| -----: | ----------------------------------------------------------- |
|   2075 | `src/lib/server/services/documents.ts`                      |
|   2048 | `src/routes/(app)/settings/groups/+page.svelte`             |
|   1915 | `src/lib/server/mcp/server.ts`                              |
|   1732 | `src/routes/(app)/doc/[id]/+page.svelte`                    |
|   1604 | `src/lib/components/sidebar/Sidebar.svelte`                 |
|   1580 | `src/routes/(app)/settings/tags/+page.svelte`               |
|   1431 | `src/routes/(app)/settings/admin/gamification/+page.svelte` |
|   1426 | `src/routes/(app)/settings/profile/+page.svelte`            |
|   1409 | `src/routes/(app)/settings/ai/+page.svelte`                 |
|   1370 | `src/routes/(app)/+layout.svelte`                           |
|   1241 | `src/routes/(app)/settings/developers/+page.svelte`         |
|   1224 | `src/lib/components/editor/Editor.svelte`                   |
|   1205 | `src/routes/(app)/settings/admin/backups/+page.svelte`      |
|   1175 | `src/lib/components/editor/CommentPanel.svelte`             |
|   1152 | `src/routes/(app)/settings/admin/storage/+page.svelte`      |

### 15 God-Module (> 15 Exports)

| Exports | Datei                                           |
| ------: | ----------------------------------------------- |
|      41 | `src/lib/server/services/documents.ts`          |
|      39 | `src/lib/server/db/schema/index.ts`             |
|      26 | `src/lib/server/gamification/service.ts`        |
|      21 | `src/lib/server/services/identity-providers.ts` |
|      21 | `src/lib/server/services/required-documents.ts` |
|      20 | `src/lib/server/services/access-control.ts`     |
|      20 | `src/lib/server/services/invitations.ts`        |
|      19 | `src/lib/server/services/webhooks.ts`           |
|      18 | `src/lib/server/services/groups.ts`             |
|      17 | `src/lib/server/email/index.ts`                 |
|      17 | `src/lib/server/services/notifications.ts`      |
|      17 | `src/lib/server/services/users.ts`              |
|      16 | `src/lib/server/api-helpers.ts`                 |
|      16 | `src/lib/server/services/push-endpoints.ts`     |
|      16 | `src/lib/server/services/tags.ts`               |

> **Caveat:** `db/schema/index.ts` (Barrel-Re-Export) ist ein legitimer Hochzähler — kein Refactor-Kandidat. `services/documents.ts` ist mit 2075 Zeilen _und_ 41 Exports der klare #1.

---

## 3. Config-Streuung (8× `process.env` außerhalb Config-Modul)

> ### ✅ STATUS 2026-06-21 — 0/8 echt (keine Aktion)
>
> Bei Durchsicht ist **keine** der 8 Stellen ein Verstoß gegen die „Zugriff nur über `config`"-Regel (die Regel betrifft das Lesen von App-Config-**Werten**):
>
> - **4× `backup` / `backup-offsite`** (`:132`, `:295`, `:178`, `:718`): alle `{ ...process.env, ... }` als **`env`-Option an `spawn`/`pg_dump`/`rclone`** — das OS-Environment wird an einen **Kindprozess** durchgereicht (PATH etc.). Lässt sich nicht durch `config` ersetzen — legitim.
> - **4× `src/mcp-server/`** (`index.ts:21`, `shims/env-dynamic-private.ts:19/20/30`): der **standalone MCP-Server** (eigenes Binary außerhalb von SvelteKit) + sein **Shim**, der `$env/dynamic/private` überhaupt erst bereitstellt (`export const env = process.env`). Dort existiert kein SvelteKit-`config` → `process.env` ist die Quelle. By-design.
>
> Lexikalisch korrekt erkannt, in der Sache aber Fehlalarme. **Nichts zu tun.**

- `src/lib/server/services/backup-offsite.ts:132`
- `src/lib/server/services/backup-offsite.ts:295`
- `src/lib/server/services/backup.ts:178`
- `src/lib/server/services/backup.ts:718`
- `src/mcp-server/index.ts:21`
- `src/mcp-server/shims/env-dynamic-private.ts:19`
- `src/mcp-server/shims/env-dynamic-private.ts:20`
- `src/mcp-server/shims/env-dynamic-private.ts:30`

---

## 4. Anhang: widerlegte Funde (104) mit Begründung

Vollständig, damit das Audit autark ist. Diese Funde wurden gegen den Code geprüft und als Fehlalarm bestätigt — **keine Aktion nötig**. (Im Tool sind sie zur Rauschunterdrückung allow-gelistet.)

### 4.1 Tenant-Isolation (60)

- **TEN-1** `src/lib/server/collaboration/hocuspocus.ts:148` — The document lookup at line 148 (by-id only) is inside loadCollabInitialState, which is called only from Database.fetch — a callback that runs after onAuthenticate has already called assertResourceAccess, which internally queries documents WHERE id=? AND teamId=actor.teamId; the documentId is thus already confirmed to belong to the actor's team before this read executes.
- **TEN-2** `src/lib/server/collaboration/hocuspocus.ts:165` — Same reasoning as TEN-1: the second documents read at line 165 (also by-id only) runs only after onAuthenticate's assertResourceAccess has verified team ownership of the documentId, so cross-tenant access is blocked at the authentication gate before Database.fetch is ever invoked.
- **TEN-3** `src/lib/server/gamification/kaizen.ts:43` — The query at line 43 uses `baseWhere` (defined at lines 36-41), which includes `eq(documents.teamId, teamId)` as the tenant scope.
- **TEN-4** `src/lib/server/gamification/kaizen.ts:67` — The query at line 67 uses `and(baseWhere, ...)`, inheriting `eq(documents.teamId, teamId)` from `baseWhere`.
- **TEN-5** `src/lib/server/gamification/kaizen.ts:78` — The query at line 78 uses `and(baseWhere, ...)`, inheriting `eq(documents.teamId, teamId)` from `baseWhere`.
- **TEN-6** `src/lib/server/gamification/kaizen.ts:83` — The query at line 83 uses `and(baseWhere, ...)`, inheriting `eq(documents.teamId, teamId)` from `baseWhere`.
- **TEN-7** `src/lib/server/queues/index.ts:251` — The query at line 249-257 filters webhookDeliveries exclusively by `eq(webhookDeliveries.webhookId, webhookId)`, where `webhookId` is a specific resource ID propagated from the job payload through `_executeDelivery` — this is an ownership-by-id scoping, not a cross-tenant list; the webhook's teamId was already validated when the job was enqueued and the secret was loaded.
- **TEN-8** `src/lib/server/scim/groups.ts:94` — The query at line 94 uses `where` which is built from `conds = [eq(groups.teamId, teamId)]` on line 89, so `teamId` scoping is present.
- **TEN-9** `src/lib/server/services/audit-export.ts:76` — readBatch is a system-level SIEM exporter that intentionally drains ALL audit events cross-tenant (global advisory-locked background job, not a per-tenant request); teamId is included in the exported payload but is not a filter by design — this is a globally-legitimate cross-tenant read analogous to session or token table scans.
- **TEN-10** `src/lib/server/services/audit-export.ts:92` — countBacklog is a system-level status helper for the same SIEM exporter that tracks a global cursor (auditExportCursor has no teamId column); the cross-tenant count is intentional and the function is only surfaced in the admin status view, not in any per-tenant context.
- **TEN-11** `src/lib/server/services/audit.ts:92` — Line 85 builds `conditions` starting with `eq(auditEvents.teamId, teamId)`, and line 93 applies it via `.where(and(...conditions))`, so the query is correctly scoped to the calling team.
- **TEN-12** `src/lib/server/services/capabilities.ts:78` — Both callers (the API route and the page server route) first call `findGroup(db, groupId, teamId)` — which scopes by teamId and returns null/404 for cross-tenant IDs — before invoking `setGroupCapabilities`, so tenant isolation is enforced at the call site even though the service's own query at line 78 omits the teamId filter.
- **TEN-13** `src/lib/server/services/collection-permissions.ts:46` — The collectionPermissions read at line 46 filters only by collectionId, but tenant isolation is already enforced by the preceding guard (lines 26-30) that validates collectionId belongs to teamId on the collections table; if that check fails, the function returns [] before this query runs.
- **TEN-14** `src/lib/server/services/collection-permissions.ts:181` — The collectionPermissions query in userHasCollectionAccess filters by collectionId without a teamId clause, but collectionId is a UUID primary key that uniquely identifies exactly one collection owned by exactly one team, so cross-tenant row leakage via this query is structurally impossible; the missing teamId is a defense-in-depth gap, not a real isolation failure.
- **TEN-15** `src/lib/server/services/documents.ts:173` — The query WHERE clause is built by buildActiveDocumentsWhere(teamId, ...) which unconditionally inserts eq(documents.teamId, teamId) as its first condition.
- **TEN-16** `src/lib/server/services/documents.ts:317` — The WHERE clause (baseWhere) is built by buildActiveDocumentsWhere(teamId, ...) which unconditionally includes eq(documents.teamId, teamId).
- **TEN-17** `src/lib/server/services/documents.ts:421` — The WHERE clause is built by buildActiveDocumentsWhere(teamId, ...) which unconditionally includes eq(documents.teamId, teamId).
- **TEN-18** `src/lib/server/services/documents.ts:773` — documentRevisions.documentId is a FK to documents.id (UUID, globally unique); scoping by documentId alone is sufficient — no cross-team revision rows can exist for a given documentId, making the missing explicit teamId filter a non-exploitable absence.
- **TEN-19** `src/lib/server/services/documents.ts:820` — Same as TEN-18: documentRevisions.documentId FK to documents.id is globally unique per team; scoping the count by documentId alone is implicitly team-scoped.
- **TEN-20** `src/lib/server/services/documents.ts:828` — Same as TEN-18/19: documentId FK transitively scopes the keepCutoff query to the correct team; no cross-team data can be accessed.
- **TEN-21** `src/lib/server/services/folder-git-mirror.ts:396` — The query filters by `connectionId` (line 399), which is `conn.id` — a value already fetched with both `eq(folderConnections.id, job.connectionId)` AND `eq(folderConnections.teamId, job.teamId)` in the enclosing function; since each `connectionId` is a UUID FK that belongs to exactly one team, scoping by it provides complete tenant isolation without a redundant `teamId` filter.
- **TEN-22** `src/lib/server/services/notifications.ts:87` — The conditions array built at line 72 includes both `eq(notifications.userId, userId)` and `eq(notifications.teamId, teamId)`, both of which are applied in the `.where(and(...conditions))` at line 88.
- **TEN-23** `src/lib/server/services/notifications.ts:305` — `pruneOldNotifications` is a system-wide maintenance cron (globally legitimate housekeeping) that intentionally sweeps all teams; it does not perform a user-facing tenant-scoped read, so no `teamId` filter is required.
- **TEN-24** `src/lib/server/services/notifications.ts:350` — The `notExists` subquery on `documents` is a correlated existence check by primary key (`documents.id = notifications.entityId`); the outer delete operates on `notifications` rows which are already implicitly tied to their own team via `entityId`, and the check is legitimately cross-team because a purged document row is gone regardless of team — adding a `teamId` filter would incorrectly keep orphaned notifications alive.
- **TEN-25** `src/lib/server/services/notifications.ts:359` — Same reasoning as TEN-24: the `notExists` subquery on `comments` is a correlated existence check by primary key; it is a correct cross-table orphan check that does not require a `teamId` filter.
- **TEN-26** `src/lib/server/services/notify.ts:295` — The userId list fed into the coalescing query is already derived from team-scoped membership lookups (listTeamUserIdsExcluding / notifyTeamExcept callers), so cross-tenant userId overlap is structurally impossible; the missing teamId is a belt-and-suspenders gap in a read-only deduplication check that cannot leak cross-tenant data or expose unauthorized rows to callers.
- **TEN-27** `src/lib/server/services/permissions.ts:208` — collectionPermissions is queried by collectionId (an opaque UUID already validated as belonging to the team via loadResourceOwnerInfo before this function is called) and groupIds returned by getUserGroupIds which is itself scoped to teamId — the collectionId FK structurally bounds rows to the correct tenant without a redundant teamId filter in this ACL lookup.
- **TEN-28** `src/lib/server/services/permissions.ts:244` — documentPermissions is queried by documentId + userId/groupIds; the documentId is validated against teamId by the caller (loadResourceOwnerInfo in assertResourceAccess) before this function is reached, and groupIds are scoped to teamId via getUserGroupIds — indirect functional scoping prevents cross-tenant leakage.
- **TEN-29** `src/lib/server/services/permissions.ts:307` — Bulk variant of TEN-27: collectionIds originate from a tenant-scoped source (the caller passes only IDs already known to belong to the team), and groupIds are scoped to teamId via getUserGroupIds, so collectionPermissions rows are effectively tenant-isolated by the collectionId IN (...) predicate.
- **TEN-30** `src/lib/server/services/permissions.ts:363` — Bulk variant of TEN-28: documentIds are pre-validated or passed from a tenant-scoped list, groupIds come from getUserGroupIds scoped to teamId, and the follow-up documents lookup at line 391 explicitly adds eq(documents.teamId, teamId) — no cross-tenant data exposure.
- **TEN-31** `src/lib/server/services/push-endpoints.ts:214` — loadPushEndpointSecretById is only ever called from executePushDelivery (line 460), which already validates the endpoint belongs to job.teamId via an explicit eq(pushEndpoints.teamId, job.teamId) WHERE clause (lines 453-457) before invoking it; no other production caller exists outside this file.
- **TEN-32** `src/lib/server/services/push-endpoints.ts:343` — The where variable is built at lines 328-330 and always includes eq(pushDeliveries.teamId, teamId); the query at line 344 uses this pre-built scoped predicate.
- **TEN-33** `src/lib/server/services/push-endpoints.ts:425` — checkAndPauseEndpoint's sole caller is executePushDelivery (line 545), which passes job.endpointId that was already verified to belong to job.teamId by the SELECT at lines 453-457; the endpointId is ownership-validated before reaching this function.
- **TEN-34** `src/lib/server/services/push-endpoints.ts:470` — The collections lookup at line 470 uses doc.collectionId obtained from findDocument(db, job.documentId, job.teamId) (line 463), which scopes to teamId in its WHERE clause (documents.ts line 510), so the collectionId FK is implicitly guaranteed to belong to the same team.
- **TEN-35** `src/lib/server/services/reactions.ts:17` — refuted on verify: The finding's code-level observation is accurate (listReactions at src/lib/server/services/reactions.ts:14-20 filters only by eq(reactions.commentId, commentId) with no teamId param/guard), but it is NOT a real exploitable tenant-isolation bug, because the load-bearing claim — "any caller with a cross-team commentId UUID would receive the other team's reactions" — has no reachable caller.

Reachability check (grep across src/ for "reactions"/"listReactions"/imports): listReactions is imported and invoked ONLY by its own test file src/lib/server/services/reactions.test.ts (lines 45,49,56,61), where commentIds are seeded inside the test's own team in a rolled-back transaction. No route, load function, service, queue, or .svelte component anywhere calls listReactions. It is effectively dead code in production.

The ONLY production code path that touches the reactions table is the write/toggle path at src/routes/api/reactions.toggle/+server.ts, which is rigorously tenant-scoped: it innerJoins documents on eq(documents.teamId, user.teamId) AND filters eq(comments.teamId, user.teamId), rejects a cross-team commentId with a generic 404, and additionally runs canReadDocument before calling toggleReaction (this is the A3-M-18 remediation explicitly noted in the route comment). toggleReaction itself takes teamId and stores it. So there is no reachable caller through which a cross-team commentId reaches listReactions.

Additionally the soft-delete dimension of the finding does not apply: the reactions schema (src/lib/server/db/schema/reactions.ts) has no deletedAt column, so there is nothing to leak via soft-delete.

Net: the missing teamId filter is a latent defense-in-depth / service-contract gap (services/CLAUDE.md does mandate teamId in every WHERE), but as a tenant-isolation vulnerability it is not real/exploitable today because the function is unreachable from any production code path and the sole live reactions path is fully scoped. The finding's reachability premise is refuted.

- **TEN-36** `src/lib/server/services/required-documents.ts:269` — The query starting at line 269 has `eq(requiredDocuments.teamId, teamId)` in its `.where()` clause at line 280, along with `isNull(documents.deletedAt)` and `isNull(documents.archivedAt)` — both tenant and soft-delete scoping are present.
- **TEN-37** `src/lib/server/services/required-documents.ts:386` — The query starting at line 386 has `eq(requiredDocuments.teamId, teamId)` in its `.where()` clause at line 397, along with `isNull(documents.deletedAt)` and `isNull(documents.archivedAt)` — both tenant and soft-delete scoping are present.
- **TEN-38** `src/lib/server/services/stars.ts:38` — The `isStarred` query scopes by `userId + documentId`; since `documentId` is a globally unique UUID that belongs to exactly one team, no cross-tenant star can be matched, making a separate `teamId` filter redundant.
- **TEN-39** `src/lib/server/services/stars.ts:50` — The existence check at line 50 uses only `userId + documentId` (UUID-globally-unique), but the immediately following document lookup at lines 59-66 enforces `eq(documents.teamId, access.teamId)` and `isNull(documents.deletedAt)` before any star is created, so tenant and soft-delete scoping are enforced by `canReadDocument` before the write.
- **TEN-41** `src/lib/server/services/storage-quota.ts:173` — The query at line 173 is scoped by `eq(storageObjects.ownerUserId, userId)`, and since `users.teamId` is a single-value column (one team per user), filtering by `ownerUserId` is implicitly tenant-scoped — a user's storage objects can only belong to their one team; the omission of an explicit `teamId` filter is intentional and documented in the JSDoc (lines 146-154).
- **TEN-40** `src/lib/server/services/storage/reconcile.ts:21` — The unscoped attachments query at line 21 is intentionally global: `getReferencedKeys` must collect ALL storage keys across ALL teams to determine which objects are orphaned system-wide; scoping by teamId would cause false-orphan deletions for other teams' files, and the function is called only from the cron admin endpoint (`/api/admin/cron.cleanup`) as a system-level sweep.
- **TEN-42** `src/lib/server/services/subscriptions.ts:74` — The isSubscribed query for documentId scopes by userId (ownership by authenticated user) + documentId (unique resource UUID), and the unique constraint on (userId, documentId, collectionId, event) means a user can only see their own subscription row; no cross-tenant data exposure is possible because userId anchors the row to the authenticated principal.
- **TEN-43** `src/lib/server/services/subscriptions.ts:84` — Same as TEN-42 but for the collectionId branch — scoped by userId (ownership) + collectionId (unique resource UUID); the authenticated user can only find their own subscription records, preventing cross-tenant leakage.
- **TEN-44** `src/lib/server/services/subscriptions.ts:103` — getDocumentSubscribers is an internal notification-dispatch helper (explicitly documented as such) that legitimately performs a global lookup by documentId to collect all subscriber userIds; the caller is expected to have already validated the document's team membership, making this an intentional cross-tenant-safe system read analogous to a token/session lookup.
- **TEN-45** `src/lib/server/services/tag-permissions.ts:67` — The query scopes by tagId (FK into team-scoped tags table), and the only external caller (tagPermissions.list/+server.ts) already verifies the tag belongs to the actor's team via `and(eq(tags.id, tagId), eq(tags.teamId, user.teamId))` before invoking listTagPermissions; no deletedAt exists on this table.
- **TEN-46** `src/lib/server/services/tag-permissions.ts:227` — The direct-user ACL query scopes by tagId + userId; its sole caller (assertTagAccess line 354) always calls loadTagInTeam first (line 340), which enforces `and(eq(tags.id, tagId), eq(tags.teamId, teamId))`, making cross-team access structurally impossible via the inherited tagId constraint.
- **TEN-47** `src/lib/server/services/tag-permissions.ts:237` — The group ACL query scopes by tagId + inArray(groupId, groupIds) + isNull(userId); same assertTagAccess call chain as TEN-46 — loadTagInTeam (line 340) precedes this call, enforcing team ownership of the tagId before any ACL lookup.
- **TEN-48** `src/lib/server/services/tag-permissions.ts:264` — tagHasAcl scopes only by tagId, but its caller assertTagAccess (line 344) already called loadTagInTeam at line 340 to confirm the tag belongs to the actor's team, so the tagId is pre-validated to the correct tenant before this query runs.
- **TEN-49** `src/lib/server/services/tags.ts:77` — This correlated `notExists` subquery on `tagPermissions` is anchored to `tags.id` (a PK via FK), and the outer query at line 125 already filters `tags.teamId = actor.teamId`; adding `teamId` to the subquery would be redundant since `tagId` uniquely identifies a tag that is already team-scoped.
- **TEN-50** `src/lib/server/services/tags.ts:84` — The `directUserAcl` correlated subquery filters `tagPermissions` by `tagId = tags.id` and `userId = actor.userId`; tenant isolation is provided indirectly through `tagId` anchored to the outer query's already team-scoped `tags` table (line 125: `eq(tags.teamId, actor.teamId)`).
- **TEN-51** `src/lib/server/services/tags.ts:99` — The `groupAcl` correlated subquery filters `tagPermissions` by `tagId = tags.id` and `groupId IN groupIds`; same reasoning as TEN-49/TEN-50 — the outer query scopes `tags` to the team, so `tagId` already pins the subquery to team-local permission rows only.
- **TEN-52** `src/lib/server/services/tags.ts:503` — The `notExists` subquery at line 503 in `listTagNamesByDocument` queries `tagPermissions` filtered only by `tagId = tags.id`, but the outer query at line 498 applies `eq(tags.teamId, teamId)`, so tenant isolation is enforced via the outer scope and the FK from `tagPermissions.tagId` to the already-team-scoped `tags` row.
- **TEN-53** `src/lib/server/services/user-export.ts:113` — The documents query is scoped to `eq(documents.createdById, userId)` — this is a GDPR Art. 15 personal data export that intentionally collects a user's own documents across all teams they may have belonged to; adding a teamId filter would incorrectly exclude cross-team history.
- **TEN-54** `src/lib/server/services/user-export.ts:124` — The comments query is scoped to `eq(comments.createdById, userId)` — same GDPR cross-team rationale as TEN-53; user-ownership is the correct isolation boundary here, not teamId.
- **TEN-55** `src/lib/server/services/user-export.ts:135` — The auditEvents query is scoped to `eq(auditEvents.actorId, userId)` — auditEvents where the user was the actor are their personal data regardless of which team the event occurred in; teamId filtering would break cross-team GDPR completeness.
- **TEN-56** `src/lib/server/services/user-export.ts:145` — The storageObjects query is scoped to `eq(storageObjects.ownerUserId, userId)` — personal file ownership is the correct isolation axis for a GDPR export; a user's uploaded files may span multiple teams.
- **TEN-57** `src/lib/server/services/user-export.ts:186` — The notifications query is scoped to `eq(notifications.userId, userId)` — notifications are per-user records; for a GDPR export, all of a user's notifications across teams should be included, making teamId scoping incorrect.
- **TEN-58** `src/lib/server/services/webhooks.ts:112` — loadWebhookSecretById is an internal worker lookup (A3-M-25) where the webhookId was already tenant-scoped at enqueue time by dispatchWebhookEvent (which filters by teamId before calling queueWebhookDelivery); looking up a signing secret by its own primary key at delivery time is a legitimately global-by-id operation equivalent to a token/session resolution, not a user-facing tenant query.
- **TEN-59** `src/routes/api/webhooks.deliveries/+server.ts:49` — Before the webhookDeliveries query (line 36), lines 28-34 fetch the webhook scoped by both eq(webhooks.id, parsed.data.webhookId) AND eq(webhooks.teamId, user.teamId), returning 404 if not found; the subsequent filter on webhookDeliveries.webhookId is therefore transitively team-scoped.
- **TEN-60** `src/routes/api/webhooks.deliveries/+server.ts:61` — The row.id values used in the inner query (line 62) come exclusively from the outer rows result set (lines 36-52), which is already transitively team-scoped via the webhook ownership check at lines 28-34, so scoping by delivery id is sufficient.

### 4.2 Soft-Delete (42)

- **SDL-1** `src/lib/server/collaboration/hocuspocus.ts:165` — The soft-delete guard is applied explicitly at lines 146-151: the function reads deletedAt first and returns null immediately if meta is missing or deletedAt is non-null; the second documents query at line 165 is only reachable when that guard has confirmed the document is not soft-deleted.
- **SDL-2** `src/lib/server/gamification/kaizen.ts:43` — The query at line 43 uses `baseWhere`, which includes `isNull(documents.deletedAt)` as the soft-delete filter.
- **SDL-3** `src/lib/server/gamification/kaizen.ts:67` — The query at line 67 uses `and(baseWhere, ...)`, inheriting `isNull(documents.deletedAt)` from `baseWhere`.
- **SDL-4** `src/lib/server/gamification/kaizen.ts:78` — The query at line 78 uses `and(baseWhere, ...)`, inheriting `isNull(documents.deletedAt)` from `baseWhere`.
- **SDL-5** `src/lib/server/gamification/kaizen.ts:83` — The query at line 83 uses `and(baseWhere, ...)`, inheriting `isNull(documents.deletedAt)` from `baseWhere`.
- **SDL-6** `src/lib/server/services/access-control.ts:231` — refuted on verify: SDL-6 is REFUTED. The triage is factually correct that loadResourceOwnerInfo (access-control.ts:223-251) omits isNull(documents.deletedAt) and so returns a non-null ownerInfo for a soft-deleted document, letting assertResourceAccess pass. But this is deliberate, documented, and does NOT result in a write on a logically-deleted resource, because the soft-delete filter is layered at the actual write, not at the permission gate.

Compensating scope (concrete evidence):

1. Deliberate design, allow-listed and documented. access-control.ts is an explicit entry in scripts/soft-delete-allowlist.json with reason: "Permission layer (buildDocumentReadAccessPredicate / canReadDocument) is deliberately lifecycle-agnostic — callers compose isNull(deletedAt) (finding C3)." The soft-delete gate (scripts/check-soft-delete-readers.mjs) is a blocking CI gate; this is a sanctioned, reasoned exemption, not an oversight.

2. Every mutating caller re-applies the soft-delete predicate in its own UPDATE WHERE clause. In documents.ts: updateDocument (l.657-670), saveDocumentContent (l.724), renameDocument (l.966), deleteDocument (l.1049,1063), archiveDocument (l.1129), copyDocument (l.1277,1313) all AND `isNull(documents.deletedAt)` into the actual write. So even though assertResourceAccess passes for a trashed doc, the subsequent UPDATE matches zero rows and returns null — no write lands on a logically-deleted resource. The premise "assertResourceAccess proceeds to allow the write on a logically-deleted resource" is false: passing the pre-check does not equal a successful write.

3. The lifecycle-agnostic behavior is REQUIRED for correctness, not a bug. restoreDocument (documents.ts:1085-1104) explicitly depends on assertResourceAccess finding soft-deleted targets, with an inline note (l.1080-1083): "assertResourceAccess does NOT filter by deletedAt, so trashed targets pass the existence check — exactly what restore needs. The narrow UPDATE below still requires deletedAt IS NOT NULL." If loadResourceOwnerInfo filtered deleted rows, restore could never authorize a restore. The compensating scope (isNull/isNotNull) lives at the write, which is the right place given both delete and restore must pass the same permission gate.

The query is correctly team-scoped (eq(documents.teamId, teamId)), so there is no tenant-isolation issue either. The soft-delete concern is fully compensated at the write layer by design. Not a real bug.

- **SDL-7** `src/lib/server/services/access-control.ts:239` — refuted on verify: The finding's literal observation is accurate — loadResourceOwnerInfo (access-control.ts:236-242) queries collections (and documents, 228-234) with only eq(id) + eq(teamId), no isNull(deletedAt) — so a soft-deleted resource passes the existence check and ownerInfo is non-null. But the conclusion ("assertResourceAccess proceeds to allow mutations on a logically-deleted resource") is wrong because of compensating scope at the actual write layer.

1. This is explicit, documented design. assertResourceAccess is a defense-in-depth PRE-check (team-isolation + capability + ACL + owner-bypass), not the soft-delete gate. documents.ts:1080-1083 states verbatim: "assertResourceAccess does NOT filter by deletedAt, so trashed targets pass the existence check — exactly what restore needs." restoreDocument MUST be able to resolve a trashed document; filtering deletedAt inside loadResourceOwnerInfo would break restore/trash flows.

2. Every mutation that must not touch trashed rows carries its own isNull(deletedAt) in the UPDATE WHERE clause: updateDocument (documents.ts:668), saveDocumentContent (724 + 758), archiveDocument (1129); updateCollection (collections.ts:158), deleteCollection (176), archiveCollection (194), unarchiveCollection (213). The route /api/collections.update calls assertResourceAccess then updateCollection, whose UPDATE is gated on isNull(collections.deletedAt) and returns null for a trashed row (route -> 404). Inverse ops that intentionally target trashed rows use isNotNull(deletedAt) (restoreDocument:1101).

So a mutation against a soft-deleted collection/document writes nothing (returns null), it does not "allow mutations on a logically-deleted resource." The soft-delete lifecycle is enforced at the write predicate, not the access pre-check — this is correct layering, and adding the filter where the finding suggests would be a regression. Not a real tenant/soft-delete isolation bug.

- **SDL-8** `src/lib/server/services/access-control.ts:372` — refuted on verify: Not a real bug. Three compensating factors, any one of which refutes it:

1. NO PRODUCTION CALLER REACHES THE FLAGGED BRANCH. The only production caller of filterReadableResources is buildTeamExportZip (src/lib/server/services/collection-zip.ts:349), and it passes kind='collection', never 'document'. A repo-wide grep confirms no production code passes 'document' to filterReadableResources — only access-control.test.ts exercises that branch. So the document path in loadResourceOwnerInfosBulk (lines 369–375, the exact lines flagged) is never hit with real caller data, and soft-deleted documents cannot be returned through it.

2. THE ONE CALLER PRE-FILTERS DOCUMENTS ON deletedAt. buildTeamExportZip fetches the documents it exports in a separate query that already applies isNull(documents.deletedAt) (collection-zip.ts:335) and isNull(archivedAt). The collection-id filter result is only used to decide which collections' (already-live) documents to include. Trashed documents are excluded before any permission logic runs.

3. DELIBERATE, DOCUMENTED DESIGN — LIFECYCLE-AGNOSTIC PERMISSION LAYER. access-control.ts is the permission layer and is intentionally soft-delete-agnostic. It is explicitly allow-listed in scripts/soft-delete-allowlist.json with the reason: "Permission layer (buildDocumentReadAccessPredicate / canReadDocument) is deliberately lifecycle-agnostic — callers compose isNull(deletedAt) (finding C3)." The sibling read helpers in the same file (buildDocumentReadAccessPredicate, canReadDocument, listDocumentReaderIds) likewise carry no deletedAt filter by design: they answer "may this actor read this resource," not "does it still exist." Soft-delete is a separate concern composed by callers (as the live caller does). The soft-delete CI gate is file-level and explicitly exempts this file for this documented reason.

The finding describes a theoretical query shape but ignores that (a) no production path supplies document IDs to it and (b) the live path already filters deletedAt upstream. Genuinely scoped/fine.

- **SDL-10** `src/lib/server/services/access-control.ts:446` — canReadDocument (line 444–448) queries the parent collection to check `isRestricted`; if the collection is soft-deleted the row is absent (`!col` → `return true`), which is the safe/correct outcome — a deleted collection imposes no restriction on the document, so omitting `deletedAt IS NULL` only makes the result more permissive in a logically correct direction.
- **SDL-11** `src/lib/server/services/access-control.ts:486` — canAccessCollection (line 484–488) returns `false` when `!col` (no row found), so a soft-deleted collection is already denied access without an explicit `isNull(collections.deletedAt)` filter — the missing filter makes the function more restrictive, not more permissive.
- **SDL-12** `src/lib/server/services/access-control.ts:619` — listDocumentReaderIds (line 617–621) uses the collection query only to detect `isRestricted`; if the collection is soft-deleted the row is absent and `col?.isRestricted ?? false` evaluates to `false`, triggering the fast-path that returns all team members — this is a minor over-notification issue, not a security escalation, and the function's purpose (fan-out for notifications) makes the safe-open default appropriate.
- **SDL-13** `src/lib/server/services/api-key-access.ts:275` — The query at line 273-277 is a team-ownership guard (eq(documents.id, documentId) AND eq(documents.teamId, teamId)), not a content read; soft-deleted documents still belong to the same team, so omitting a deletedAt filter is intentional and safe — it allows ACL override cleanup even for trashed documents without leaking any data.
- **SDL-14** `src/lib/server/services/backup.ts:245` — refuted on verify: Not a real bug. The query at backup.ts:243-245 intentionally selects ALL collections with no WHERE clause because runMarkdownExport is a system disaster-recovery backup documented as "Exports all collections for all teams" (line 231), invoked ONLY from the scheduled backup worker (line 876, weekly cron) with no HTTP/user caller.

No tenant leak: each collection is exported under makeSystemActor(col.teamId) built from that row's own teamId (line 266), so collections are never exported under a foreign team. The "tenant isolation" framing of the triage does not hold.

Soft-deleted inclusion is correct for a backup, not a leak: the codebase's soft-delete rule (db/CLAUDE.md, "Default-Queries filtern WHERE deleted*at IS NULL") scopes the isNull requirement to default user-facing reads. A DR backup that silently dropped trash/retention rows would be a defective backup; soft-deleted rows are still live DB data a restore must reproduce. The enforced lint:soft-delete gate (scripts/check-soft-delete-readers.mjs) targets unfiltered \_document* readers, and the inner documents query in buildCollectionMarkdownZip (collection-zip.ts:86-93) IS properly filtered with isNull(documents.deletedAt) and isNull(documents.archivedAt) — that is the content-exposure surface the gate cares about, and it is covered.

Furthermore, including a soft-deleted collection leaks essentially nothing: deleteCollection (collections.ts:168-181) only sets collections.deletedAt; it does NOT soft-delete the collection's documents. Per the docstring (line 166) "Documents in the collection remain but lose their collectionId," so after deletion the inner query (collectionId = X AND deletedAt IS NULL) matches few/no rows for a soft-deleted collection.

Compensating scope found: (1) per-row teamId carried into makeSystemActor; (2) explicit system-actor DR-completeness design; (3) downstream documents query is soft-delete + archive filtered; (4) collection soft-delete dissociates rather than cascade-deletes documents. The missing isNull(collections.deletedAt) is intentional backup-completeness, not a tenant/soft-delete isolation bug.

- **SDL-15** `src/lib/server/services/collection-permissions.ts:28` — refuted on verify: The query at lines 26-30 of src/lib/server/services/collection-permissions.ts indeed filters only on collections.id and collections.teamId with no isNull(collections.deletedAt) guard. However, there is a compensating scope at the caller layer that prevents this from being a real, exploitable soft-delete isolation bug.

getCollectionPermissions has exactly ONE production caller: src/routes/api/collections.permissions.list/+server.ts (the only other references are in the \*.test.ts file). That handler, at lines 19-20, first calls findCollection(event.locals.db, collectionId, user.teamId) and returns 404 ('Collection not found') if it returns null. findCollection (src/lib/server/services/collections.ts:117-130) builds its WHERE clause as and(eq(collections.id, id), eq(collections.teamId, teamId), isNull(collections.deletedAt)) — i.e. it explicitly excludes soft-deleted collections. So a soft-deleted collection is rejected with 404 BEFORE getCollectionPermissions is ever invoked; its permissions can never actually be returned.

The handler additionally enforces capability (can(capabilityUser, 'collection.manage_permissions')) and the inner permissions query is keyed on collectionId, with teamId isolation guaranteed by the findCollection gate. The local function's WHERE is thus collectionId-scoped and the deletedAt + teamId scoping is supplied by the mandatory caller-side findCollection guard.

Caveat (not a refutation): per the project's own rule that every read path filter in SQL rather than rely on the caller, adding isNull(collections.deletedAt) to this function's own WHERE would be a sound defense-in-depth hardening, and would protect against any future second caller that forgets the findCollection pre-check. But as the code stands today, no real tenant/soft-delete isolation bug is reachable — the soft-deleted-collection case is already excluded by the only caller. Hence refuted.

- **SDL-16** `src/lib/server/services/collection-permissions.ts:75` — refuted on verify: The finding's literal observation is correct (the queries at lines 76/84 in setCollectionRestricted filter on id + teamId but omit isNull(collections.deletedAt)), but the asserted impact does not hold because of a compensating scope at the caller. The only production caller is src/routes/api/collections.restrict/+server.ts. At line 22 it calls findCollection(db, collectionId, teamId) and returns 404 at line 23 when null. findCollection (src/lib/server/services/collections.ts:117-130) explicitly filters isNull(collections.deletedAt), so a soft-deleted collection is rejected before setCollectionRestricted is ever invoked. A grep confirms setCollectionRestricted has no other production callers (only the route, the service definition, and the test file). Furthermore, this is a tenant-scoped boolean flag toggle: teamId is enforced in every WHERE clause inside setCollectionRestricted (lines 76, 84, and the permission upsert at 89), so there is no cross-tenant isolation impact even hypothetically. The transaction also re-reads under teamId scope and returns early if absent. Therefore this is not a real tenant/soft-delete isolation bug. (At most it could be tightened defense-in-depth by adding isNull(deletedAt) to the service query, but it is not a genuine vulnerability.)
- **SDL-19** `src/lib/server/services/collection-zip.ts:495` — The `documents` query at lines 493-498 only reads `sortOrder` to compute the next insertion sort position (used as `maxRow?.max ?? 0 + 1000`), and is already scoped by both `teamId` and `collectionId`; including soft-deleted rows in this metadata-only max calculation exposes no deleted content and causes no security impact.
- **SDL-21** `src/lib/server/services/comments.ts:71` — The omission of `isNull(comments.deletedAt)` is intentional and documented at lines 37–40 (F-05-003): tombstoned root comments are deliberately included so thread structure and reply authorship remain visible, with `deletedAt` returned for the UI to render a 'deleted' badge — this is an explicit opt-in to include soft-deleted rows.
- **SDL-22** `src/lib/server/services/comments.ts:331` — refuted on verify: Not a real bug. File: /Volumes/Workiworki/Projekte/Orimora/Orimora-App/src/lib/server/services/comments.ts.

TENANT ISOLATION is fully enforced, so the "tenant" half of the claim is wrong: assertCommentThreadAccess checks row.teamId !== actor.teamId (line 335) and throws AccessDeniedError NOT_FOUND for cross-team/non-existent comments; both resolveThread (line 283) and unresolveThread (line 303) additionally scope their UPDATE with eq(comments.teamId, actor.teamId); and the helper calls assertResourceAccess(db, actor, {kind:'document', id: row.documentId}, 'write', {capability:'document.create'}) (line 339) — the full two-layer ADR-0003 gate. No cross-tenant write is possible.

The SOFT-DELETE half is also fine, because the missing isNull(comments.deletedAt) guard is intentional given the comment tombstone semantics, which differ from the standard document soft-delete model:

- Per the schema comment (comments.ts schema lines 25-28, F-05-003) and deleteComment (lines 230-264), only ROOT comments that still have live replies get a deletedAt tombstone; leaf comments are hard-deleted (lines 260-263). The tombstone only redacts the author's content to a '[deleted]' placeholder (DELETED_COMMENT_PLACEHOLDER, line 84) to preserve replies authored by other users — it does NOT remove the thread.
- listComments deliberately RETURNS tombstoned roots (documented lines 37-40: "tombstoned root comments are returned so the thread structure stays visible") — i.e. a tombstoned root is still a live, visible thread with active replies.

Therefore resolving/unresolving such a thread is a legitimate moderation action on a still-active thread, not access to deleted/hidden data. The only observable effect the triage cites — resolvedAt being set on a tombstoned root — crosses no security boundary: no cross-tenant access, no resurrection of deleted content, no information disclosure. The lint:soft-delete gate enforces deletedAt IS NULL for document readers only, and for comments deletedAt means "author text redacted," not "thread gone." Compensating scope (teamId equality + document write capability/ACL gate) is present and sufficient.

- **SDL-24** `src/lib/server/services/documents.ts:173` — buildActiveDocumentsWhere adds isNull(documents.deletedAt) when options.deleted is falsy, or isNotNull when options.deleted is true — deletedAt is always filtered.
- **SDL-25** `src/lib/server/services/documents.ts:317` — baseWhere is built by buildActiveDocumentsWhere which handles isNull(documents.deletedAt) / isNotNull branch based on options.deleted.
- **SDL-26** `src/lib/server/services/documents.ts:421` — baseWhere is built by buildActiveDocumentsWhere which handles the deletedAt filter (isNull by default, no deleted option is passed so active docs only).
- **SDL-27** `src/lib/server/services/documents.ts:508` — findDocument intentionally omits deletedAt filter by design — it is used for restore, pre-delete snapshots, and MCP re-fetches after mutations; callers inspect the returned deletedAt field to determine document state.
- **SDL-29** `src/lib/server/services/documents.ts:578` — The maxSortResult query at lines 576-592 includes isNull(documents.deletedAt) at line 588.
- **SDL-30** `src/lib/server/services/documents.ts:599` — The collaborativeId count intentionally reads all documents including deleted ones to generate a monotonically increasing DOC-N identifier that avoids ID reuse — omitting deletedAt is a deliberate design choice.
- **SDL-33** `src/lib/server/services/documents.ts:1333` — The maxRow SELECT in copyDocument (lines 1331-1347) includes isNull(documents.deletedAt) at line 1343.
- **SDL-34** `src/lib/server/services/documents.ts:1563` — renumberSiblings includes isNull(documents.deletedAt) at line 1573 in its WHERE clause.
- **SDL-35** `src/lib/server/services/documents.ts:1618` — isAncestor is a cycle-prevention CTE that intentionally traverses the structural parent chain regardless of soft-delete state — including deleted intermediate nodes is correct so move/copy cannot create a cycle through a previously-deleted ancestor.
- **SDL-36** `src/lib/server/services/documents.ts:1622` — Same CTE as SDL-35; the recursive UNION leg also intentionally omits deleted_at to detect structural cycles through any parent node regardless of its soft-delete state.
- **SDL-40** `src/lib/server/services/notifications.ts:350` — The code comment at line 330 explicitly states by design: 'A soft-deleted document still has a row, so its notification is kept until the row is purged' — omitting `deletedAt IS NULL` is intentional to prevent premature orphan-cleanup of notifications pointing at trashed (soft-deleted) documents.
- **SDL-41** `src/lib/server/services/notifications.ts:359` — Comments use `deletedAt` as a tombstone for root comments with replies (F-05-003); omitting `deletedAt IS NULL` is intentional — a tombstoned comment row still exists in the DB, so its notification is correctly kept alive and only removed when the row itself is hard-deleted (via cascade from document purge).
- **SDL-42** `src/lib/server/services/notify.ts:465` — refuted on verify: The factual observation is accurate — the parent-comment query at notify.ts:463-468 filters by id + teamId but omits isNull(comments.deletedAt), and comments has a deletedAt tombstone (F-05-003). But it is NOT a genuine tenant/soft-delete isolation bug, for compensating reasons:

1. Tenant scope IS present and correct: eq(comments.teamId, input.teamId) is in the where-clause, and teamId comes from the authenticated user.teamId in the caller (src/routes/api/comments.create/+server.ts:35), not attacker input. There is no cross-tenant path, so the 'tenant isolation' framing is unsupported.

2. createdById is DELIBERATELY preserved on tombstone, by explicit design — it is not soft-deleted data. Per F-05-003 (comments.ts:185-192, 249-252), tombstoning only replaces `content` with DELETED_COMMENT_PLACEHOLDER and sets deletedAt; the author identity is intentionally retained so reply authorship survives (GDPR Art. 17 rationale — author A's deletion must not erase replies by B/C/D, and attribution stays). Reading createdById of a tombstoned comment retrieves a field the system keeps live on purpose, not deleted content.

3. No soft-deleted content is exposed: the query selects ONLY createdById (not content); the comment_reply template carries only actorLabel + documentTitle (and the document is already gated by the trashed-doc isNull(documents.deletedAt) check at 448-454). The tombstoned comment's content is never read or delivered.

4. The notify recipient is the tombstoned comment's OWN author. In the only reachable scenario (a new reply to an already-tombstoned root comment), the comment_reply goes to that comment's author — no third party receives anything, so there is no information disclosure.

At worst this is a minor soft-delete completeness nicety (a tombstoned thread arguably shouldn't fan out fresh reply notifications), but it breaches no tenant boundary and leaks no soft-deleted data. The finding's stated impact — createdById retrieval 'violating the soft-delete contract' — does not hold because createdById survival across tombstone is the intended design, and the soft-delete lint gate (scripts/check-soft-delete-readers.mjs) protects only the documents table, not comments, confirming comments.deletedAt has no enforced reader-filter contract here.

- **SDL-44** `src/lib/server/services/permissions.ts:259` — refuted on verify: REFUTED. The unscoped parent-collection lookup at permissions.ts:257-261 (eq(documents.id, documentId) only) is compensated by team-scoping in BOTH and ONLY callers, so it can never receive a foreign-team or unvalidated documentId, and even if it resolves a collectionId from a soft-deleted same-team document it leaks nothing.

Caller 1 — assertResourceAccess (access-control.ts:155): before resolveEffectivePermission -> getEffectiveDocumentPermission is reached at line 189, loadResourceOwnerInfo (line 173) runs a team-scoped query `eq(documents.id,id) AND eq(documents.teamId,teamId)` and throws AccessDeniedError('NOT_FOUND') at line 176 for any foreign-team/non-existent doc. The exact same resource.id is then passed to getEffectiveDocumentPermission, so the unscoped lookup only ever sees an already-team-validated id.

Caller 2 — canReadDocument (access-control.ts:435, call at 452): explicit caller contract (lines 430-433) requires `doc` already team-scoped via findDocument(db,id,teamId) (documents.ts:510 filters eq(documents.teamId,teamId)); it also resolves the parent collection within access.teamId at line 447 before the call. doc.id passed at line 456 is the team-scoped id.

Leak analysis: getEffectiveDocumentPermission returns non-null only via getEffectiveCollectionPermission (permissions.ts:190-220), which matches collectionPermissions rows for THIS userId/groupIds only and returns null otherwise — never grants by mere existence. Because the documentId is already team-validated, any resolved collectionId belongs to the actor's own team, so the returned level reflects only the actor's own explicit ACL grants on a same-team collection. No cross-tenant access. The soft-delete case is a no-op: the computed permission is identical to a live document and purely additive same-team ACL; whether a deleted doc may be operated on is a separate data-loading concern at the caller layer, not worsened by this lookup.

The bulk variant getEffectiveDocumentPermissionsBulk DOES filter eq(documents.teamId,teamId) (line 391) precisely because it accepts an un-pre-validated id list and silently drops foreign ids (per its doc at access-control.ts:285-286); the single-resource variant deliberately relies on caller-side team validation. The asymmetry is by design, not a missing guard. No real tenant/soft-delete isolation bug.

- **SDL-45** `src/lib/server/services/permissions.ts:390` — refuted on verify: REFUTED. `getEffectiveDocumentPermissionsBulk` (permissions.ts:345-415) is a permission-LEVEL RESOLVER, not a document content reader. The lines 388-391 query selects only `{ id, collectionId }` and the function returns only `Map<string, PermissionLevel | null>` — it never surfaces document content, titles, or any user-visible/leakable data. Omitting `isNull(documents.deletedAt)` here cannot itself disclose trash content; it only computes whether an actor would have a permission grant on an id.

This omission is a deliberate, documented architectural decision, not an oversight:

1. Its per-doc twin `getEffectiveDocumentPermission` (permissions.ts:257-261) ALSO omits the deletedAt filter — the bulk variant intentionally mirrors it (see the function's own docstring: "Mirrors getEffectiveDocumentPermission (per-doc) inheritance rules").
2. The sibling permission layer in `services/access-control.ts` is explicitly allow-listed in `scripts/soft-delete-allowlist.json` with the reason: "Permission layer ... is deliberately lifecycle-agnostic — callers compose isNull(deletedAt) (finding C3)." The repo's `lint:soft-delete` gate codifies that permission/predicate layers compose the deletedAt filter at the CALLER, next to the access predicate (audit/2026-06-19-umsetzungsplan.md §2.1, lines 76-82 "Doppel-Streuung", finding C3), to be unified in documentRepository in Phase 3. That audit's REAL soft-delete bugs (P0-1 getBacklinks, P0-3 hocuspocus content-load, P0-4 notify) are all content-exposing readers — none are permission resolvers like this one.

3. Caller scoping confirms no leak in practice: the bulk document-permission resolver is reached only via `filterReadableResources` (access-control.ts:329, document branch). Its sole production caller is `buildTeamExportZip` (collection-zip.ts:349), whose document load query already filters `isNull(documents.deletedAt)` AND `isNull(documents.archivedAt)` (collection-zip.ts:332-337) before any id flows downstream — and it actually invokes `filterReadableResources` with kind='collection', so the document branch isn't even exercised there. Every other consumer of these permissions goes through `canReadDocument`, which is fed document rows the callers source via deletedAt-filtered queries / documentRepository.

So there is a compensating scope (teamId is present on the query; deletedAt is composed at the reader/caller layer by deliberate design), the function leaks no content, and the only production path is deletedAt-filtered upstream. Not a genuine tenant/soft-delete isolation bug — at most a latent invariant that the codebase's own gate intentionally manages elsewhere.

- **SDL-46** `src/lib/server/services/push-endpoints.ts:470` — refuted on verify: Not a real tenant/soft-delete isolation bug. The collection lookup at push-endpoints.ts:468-472 (eq(collections.id, doc.collectionId)) is reached only after two team-scoping gates, so there is no isolation boundary to cross:

1. Endpoint scoping: executePushDelivery loads the endpoint with `and(eq(pushEndpoints.id, job.endpointId), eq(pushEndpoints.teamId, job.teamId))` (line 456) and returns early if missing. The webhook receiver is the team's OWN configured endpoint.
2. Document scoping: doc = findDocument(db, job.documentId, job.teamId) (line 463), whose WHERE is `and(eq(documents.id, id), eq(documents.teamId, teamId))` (documents.ts:510). So doc.collectionId is a value read from a row owned by job.teamId.
3. Same-team invariant on collectionId: a document's collectionId can only ever be set to a collection in its own team — assignment is validated with `and(eq(collections.id, input.collectionId), eq(collections.teamId, teamId), isNull(collections.deletedAt))` (documents.ts:1487-1489), plus the FK collections.teamId -> teams.id. Therefore the collection name resolved at 468-472 always belongs to the SAME tenant that owns the document and the webhook endpoint. No cross-tenant leak exists.

The only residual effect the triage describes is that a collection the same team soft-deleted (deleteCollection just sets deletedAt; collections.ts:168-181, and on a soft-delete the FK ON DELETE SET NULL does not fire, so the document can retain a collectionId pointing at a trashed collection) could have its name appear in the payload. But (a) collection_id is already in the payload unconditionally (line 501), and (b) the recipient is the team's own webhook seeing the team's own trash-collection name. That is at most a minor same-tenant staleness/cosmetic nit, not a tenant- or authorization-boundary violation. The finding's core claim — that this is a genuine tenant/soft-delete ISOLATION bug — is refuted by the teamId scoping on both the endpoint and the document and the same-team-only collectionId invariant.

- **SDL-47** `src/lib/server/services/tag-filter.ts:20` — The correlated EXISTS subquery at line 31 explicitly scopes tags via `t.team_id = ${teamId}`, and the predicate is designed to be ANDed into an outer query (from the search or document-list service) that already enforces document-level `deletedAt` filtering — this helper does not independently read documents, only checks tag membership within the correct team.
- **SDL-49** `src/lib/server/services/user-export.ts:124` — The comments query deliberately omits `isNull(comments.deletedAt)` and even selects the `deletedAt` field (line 120) — including soft-deleted records is an explicit, correct design choice for a GDPR Art. 15 access/portability export.
- **SDL-50** `src/lib/server/subscribers/git-mirror-folder.subscriber.ts:20` — refuted on verify: Not a real bug. The flagged query (git-mirror-folder.subscriber.ts lines 18-22) selects ONLY documents.collectionId, scoped by id + teamId — it reads no document content and merely maps the published doc to its collection to enqueue a debounced git-mirror sync job. No soft-deleted content can leak through it. The actual content export, fetchCollectionPublishedDocs in src/lib/server/services/folder-git-mirror.ts (lines 244-261), filters the documents WHERE clause with isNull(documents.deletedAt) (plus isNotNull(publishedAt), isNull(archivedAt)), so a trashed document is never mirrored. As defense-in-depth, git-mirror-core.ts line 299 also does `if (doc.deletedAt) continue;` before writing each file. The subscriber is also explicitly allow-listed in scripts/soft-delete-allowlist.json ("Reads collectionId only, gated on the document.published event."). Even in the worst case where the subscriber fired for a soft-deleted doc, it would only trigger a debounced full-collection resync that re-reads documents with the deletedAt filter applied — excluding the trashed doc. The omission of isNull(deletedAt) in the subscriber's collectionId lookup is correct, not a tenant/soft-delete isolation flaw.
- **SDL-52** `src/routes/api/ai.images.generate/+server.ts:106` — refuted on verify: Not a real bug. (1) Tenant isolation IS enforced: the query at lines 104-108 filters eq(documents.teamId, user.teamId), so a cross-tenant document can never pass — the "tenant isolation" part of the finding is plainly false. (2) The omitted isNull(documents.deletedAt) is intentional and explicitly allow-listed: scripts/soft-delete-allowlist.json lists src/routes/api/ai.images.generate/+server.ts with reason "Team-validation existence check that documentId belongs to the team before attaching a generated image," verified in audit/2026-06-19-umsetzungsplan.md §2.1. The sibling endpoint src/routes/api/attachments.upload/+server.ts uses the byte-for-byte identical pattern (id + teamId, no deletedAt) and is allow-listed for the same reason — a deliberate, consistent design decision, not an oversight. (3) The soft-delete gate's documented purpose (per check-soft-delete-readers.mjs header) is to stop _readers_ from leaking trashed content into discovery surfaces (backlinks, collab editor, listings). This is a write/existence-check surface: it selects only documents.id (no content) purely to confirm same-team ownership before attaching. Attaching a freshly-generated image to a same-team trashed document leaks nothing across tenants and exposes no trashed content. (4) No downstream harm: if the doc is restored it just has an extra image the team itself generated; if it is permanently deleted, attachments.documentId is onDelete:set null and the 7-day orphan-purge job reaps the row. The allow-list note for access-control.ts confirms the permission layer is deliberately lifecycle-agnostic. The triage misread a benign same-team trash-attach edge case as a tenant/soft-delete isolation bug.
- **SDL-54** `src/routes/api/apiKeys.setDocumentOverride/+server.ts:32` — refuted on verify: Not a real tenant/soft-delete isolation bug. (1) Tenant isolation is intact: the lookup at lines 30-34 filters `eq(documents.teamId, user.teamId)` and the API-key lookup at 22-26 filters `eq(apiKeys.userId, user.id)`, plus the write `setDocumentOverride(..., user.teamId, ...)` calls `assertApiKeyBelongsToTeam` (F-06-003 defense-in-depth) — so there is no cross-team access. (2) The omitted `isNull(documents.deletedAt)` is by design here: this query is a write-side existence check (does this documentId belong to my team?) that gates inserting an ACL override row keyed only on `documentId`. It reads no document content, so there is no soft-delete read-leak. (3) The override is inert against a trashed doc: every read surface that consumes `apiKeyDocumentOverrides` (via `loadAccessMap`/`resolveDocumentAccess` in src/lib/server/mcp/server.ts and the /api/v1 document routes) first fetches the document through `findDocument` (src/lib/server/services/documents.ts:484), which selects `deletedAt`, and the read handlers explicitly branch on `doc.deletedAt` (server.ts:585, 1345) and additionally enforce `canReadDocument`. Soft-deleted content is never returned regardless of an override row. (4) This is an explicitly triaged, allow-listed decision: scripts/soft-delete-allowlist.json lists `src/routes/api/apiKeys.setDocumentOverride/+server.ts` with reason "Team-validation existence check before setting an override — no read-leak", verified in audit/2026-06-19-umsetzungsplan.md §2.1, and the blocking `lint:soft-delete` gate (scripts/check-soft-delete-readers.mjs) accepts it. At worst a stale ACL row can be written for a trashed (still recoverable) doc, which is cosmetic and harmless, not an isolation defect.
- **SDL-55** `src/routes/api/attachments.upload/+server.ts:65` — refuted on verify: REFUTED. The finding is technically accurate about the SQL (lines 63-67 omit isNull(documents.deletedAt)) but mischaracterizes it as a "tenant/soft-delete isolation bug." It is neither.

(1) No tenant-isolation issue: the query filters eq(documents.teamId, user.teamId). A soft-deleted document still belongs to the caller's own team, so there is no cross-tenant leak — the worst case is a user attaching an image to their own team's trashed document.

(2) Not a soft-delete READ/discovery leak: the SELECT returns only documents.id (no content) and is used purely as an authorization existence/ownership gate before storeImageAttachment. The repo has a dedicated, BLOCKING CI gate for exactly this risk — scripts/check-soft-delete-readers.mjs (0-violation policy, stale entries also fail). That gate's allow-list (scripts/soft-delete-allowlist.json:9) explicitly and intentionally exempts this exact file: "Team-validation existence check that the upload target document belongs to the caller's team." The exemption was audited and verified (audit/2026-06-19-umsetzungsplan.md §2.1), so the missing deletedAt filter is a deliberate, documented design decision — not an oversight.

(3) The identical pattern is applied consistently across sibling write-auth checks (ai.images.generate, apiKeys.setDocumentOverride, api-key-access.ts), all allow-listed as team-validation existence checks that omit deletedAt by design.

(4) Impact is benign and self-correcting: no data is exposed, no boundary is crossed, and the attachments service tracks/purges orphan attachments. The compensating scope (enforced teamId filter + audited soft-delete allow-list exemption) is present, so this is not a real bug.

- **SDL-56** `src/routes/api/reactions.toggle/+server.ts:23` — The comments table read at line 23 is scoped by `eq(comments.teamId, user.teamId)` in the `.where()` clause on line 28, and the joined documents table is additionally filtered by `eq(documents.teamId, user.teamId)` in the `innerJoin` condition on line 26.
- **SDL-57** `src/routes/uploads/attachments/[teamId]/[filename]/+server.ts:52` — refuted on verify: Not a real bug — the omission of isNull(documents.deletedAt) at line 53 is explicit, reviewed, and documented intent, not an isolation leak.

Compensating evidence:

1. This exact file is allow-listed in scripts/soft-delete-allowlist.json: "Permission-gated direct retrieval surface (canReadDocument), not a discovery surface; an authorized user may still fetch a trashed document's attachment binary until permanent delete." The blocking lint:soft-delete gate (check-soft-delete-readers.mjs) treats this as an intentional exception, not a violation.
2. canReadDocument (access-control.ts:435) is deliberately lifecycle-agnostic; its own allow-list entry documents this as audit finding C3: the permission layer does not filter deletedAt, callers compose it. The route is a retrieval surface, so it does not.
3. The behavior is consistent system-wide: documents.ts:936-938 states the read pre-check intentionally passes for trashed docs "because owners/admins must be able to inspect their state." Soft-delete is trash/retention (DSGVO section of CLAUDE.md: true erasure is a separate path); orphaned attachments are purged separately (attachments.ts), and permanent document deletion removes the binary.
4. Tenant/ACL scope is fully enforced on this path: line 31-33 rejects cross-team callers (locals.user.teamId !== teamId -> 401); the documents query binds eq(documents.teamId, teamId) (tenant scope); canReadDocument still enforces restricted-collection ACLs. Only the original creator or a system admin — parties who legitimately retain access to their own trashed content — can fetch it.

The triage reason correctly describes the query (it does omit the deletedAt filter and the creator passes the ownership check at access-control.ts:441), but mislabels intended retain-access-to-own-trash behavior as a tenant/soft-delete isolation bug. There is no cross-tenant leak and no access by anyone who couldn't already read the live document.

### 4.3 Idempotenz (1)

- **IDM-1** `src/lib/server/services/webhooks.ts:41` — Line 41 is the .insert(webhooks).values({...}) statement inside createWebhook, which is a write (INSERT with .returning()), not a read — there is no SELECT to be missing an idempotency or scoping filter, and the insert itself includes teamId in the values.

### 4.4 Logging (1)

- **LOG-1** `src/routes/(app)/settings/typography/+page.svelte:348` — The `console.log` at line 348 is static display text inside a `<pre><code>` HTML block (a code sample demonstrating typography), not executable production code; the linter misidentified template/demo content as a real console call.
