# Architektur-Analyse: `services/documents.ts` (Monolith)

- **Datum:** 2026-06-29
- **Datei:** `src/lib/server/services/documents.ts` — **1877 Zeilen**, 29 exportierte Funktionen/Typen, 5 private Helfer.
- **Ziel:** Aufbau verstehen, Kopplung kartieren, sinnvolle Schnitte (SoC/DRY) bestimmen — und was bewusst **nicht** zerschnitten wird. Mit Blick auf Sicherheit, Qualität, Wartbarkeit. Reine Analyse, kein Code.
- **Methode:** Vollständige Lektüre (Agent-Map + manuell verifizierte Kern-/Security-Stellen), Konsumenten- und Gate-Constraints erhoben.

---

## 1. Kennzahlen & Kopplung

- **Konsumenten:** 48 Dateien importieren aus `services/documents`. Heißeste Funktion: `findDocument` (15 Dateien), dann `createDocument` (8), `saveDocumentContent`/`listDocuments`/`deleteDocument` (5). Die Tree-/Lifecycle-Ops je 2–3.
- **Downstream-Deps:** drizzle, `db`, Schema (`documents`/`collections`/`users`), `access-control` (assertResourceAccess, resolveDocumentReadFilter, canReadDocument, canAccessCollection, requireDestructiveCapability), `tag-filter`, `templates`, `backlinks`, `markdown`. **Keine** Abhängigkeit zur Collaboration-/MCP-Schicht (die hängt an `documents.ts`, nicht umgekehrt — saubere Richtung).
- **Gate-Constraints (dürfen bei Extraktion nicht brechen):**
    - **Soft-Delete-Gate:** `documents.ts` ist **nicht** allow-gelistet → alle Reader filtern `deletedAt` selbst. Jedes extrahierte Reader-Modul wird vom Gate gescannt und muss die Filter mitnehmen (oder begründet auf die Allow-Liste).
    - **Repo-Boundary-Gate:** `documents` ist **keine** bewachte Tabelle (bewacht: users/teams/notifications/apiKeys/apiKeyOwnershipTransfers). Direkte `db.insert/update/delete(documents)` sind erlaubt → Extraktion berührt das Gate nicht.
    - **File-Size-Ratchet:** Baseline 1877. Extraktion senkt sie real (Gegenstück zu H-2/H-3 aus dem Vor-Audit).

> **Leitlinie (wichtig):** Die Zeilenzahl ist ein **Warnsignal, kein Ziel.** „< 1700" bedeutet
> nicht „passt, fertig". Das eigentliche Ziel ist **Trennung der Verantwortlichkeiten**,
> einzeln verständliche/transparente Methoden und klare Modulgrenzen (SoC/DRY) — also
> wartbare Struktur. Jede Extraktion wird daran gemessen, ob sie einen kohäsiven, gut
> dokumentierten Baustein schafft, nicht ob sie eine Zahl senkt. Mängel werden beim
> Herauslösen mitbehoben (nicht nur verschoben).

---

## 2. Architektur-Karte (Cluster + interne Kopplung)

Der interne Aufrufgraph ist **flach** (max. Tiefe 2). Cluster:

| Cluster            | Funktionen                                                                                                                                                 | ~Zeilen | Geteilte interne Teile                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Read/Query**     | countDocuments, listDocuments, listDocumentsPaginated, listSidebarDocuments, listDeletedDocuments, listArchivedDocuments, listChildDocuments, findDocument | ~240    | `buildActiveDocumentsWhere`, `buildCursorWhere`, Typen `ActiveDocumentFilterOptions`/`DocumentListCursor`/`SidebarDocument` |
| **Create**         | createDocument                                                                                                                                             | ~119    | `CreateDocumentInput`; templates, markdown, backlinks                                                                       |
| **Content-Save**   | persistContent, recordContentUpdate, saveDocumentContent                                                                                                   | ~94     | `stableStringify`; backlinks. Auch externe API (Collab/Body-Port)                                                           |
| **Metadata**       | updateDocument, renameDocument                                                                                                                             | ~45     | `UpdateDocumentInput`                                                                                                       |
| **Lifecycle**      | deleteDocument, restoreDocument, archiveDocument, unarchiveDocument, togglePublish                                                                         | ~142    | ruft `listActiveDescendantIds` (Tree-Brücke)                                                                                |
| **Copy/Duplicate** | duplicateDocument, copyDocument                                                                                                                            | ~185    | ruft `isAncestor` (Tree-Brücke)                                                                                             |
| **Tree/Ordering**  | moveDocument, reorderDocument, renumberSiblings, listActiveDescendantIds + privat `isAncestor`, `propagateCollectionToDescendants`                         | ~360    | dichtester Algorithmus-Kern (rekursive CTEs, fractional sortOrder, Zyklus-Guard, Collection-Cascade)                        |
| **Cron-Cleanup**   | permanentlyDeleteDocument, emptyTrash, purgeExpiredTrash                                                                                                   | ~22     | keine                                                                                                                       |
| **Breadcrumb**     | getDocumentBreadcrumb                                                                                                                                      | ~85     | canReadDocument, canAccessCollection                                                                                        |

**Geteilter Kern (Hotspots):**

- `buildActiveDocumentsWhere` (+`buildCursorWhere`) — die Query-DSL des Read-Clusters, 3 Abhängige, alle intern.
- **Tree-Primitiven** `listActiveDescendantIds`, `isAncestor`, `propagateCollectionToDescendants` — von **drei** Clustern genutzt: Tree/Ordering, Lifecycle (`deleteDocument`→listActiveDescendantIds) und Copy (`copyDocument`→isAncestor). Das ist die einzige cluster­übergreifende Verflechtung.
- `persistContent`/`recordContentUpdate` — der **einzige** Body-Schreibpfad, extern von Collab-Store + Body-Command-Port genutzt → müssen exportiert + zusammen bleiben.

---

## 3. SoC-Bewertung (vermischte Verantwortlichkeiten)

- **`createDocument` (~119 Z.)** macht fünf Dinge: Template-Auflösung, Content/Text-Defaulting, sortOrder-Berechnung, collaborativeId-Allocation, Insert + Backlink-Reindex. Kandidat für interne Zerlegung (private Helfer), nicht zwingend Extraktion.
- **`reorderDocument` (~164 Z., größte Funktion)** enthält **zwei** vollständig getrennte Algorithmen ('into' vs 'before/after') in einem Body → sollte zwei Funktionen sein.
- **`getDocumentBreadcrumb`** verschränkt Traversierung + Per-Schritt-Authz + Collection-Lookup.
- Tree/Ordering vs. Read/Content sind **sauber getrennt** (keine Kreuzaufrufe außer den Tree-Brücken) — die Clustergrenzen sind real, nicht künstlich.

---

## 4. DRY-Bewertung (verifizierte Wiederholungen)

1. **„max sortOrder des letzten Geschwisters"-Lookup** 3× nahezu identisch kopiert: `createDocument` (L551–567), `copyDocument` (L1255–1271), `reorderDocument` 'into' (L1609–1621). → Kandidat `nextSiblingSortOrder(tx, teamId, collectionId, parentId)`.
2. **`collectionId ? eq(...) : isNull(...)` / `parentId ? … : …`-Ternär** (Sibling-Scope) an ~5 Schreibstellen wiederholt (L557, L1261, L1502, L1683, …); im Read-Cluster ist das in `buildActiveDocumentsWhere` zentralisiert, die Write-Pfade reimplementieren es. → Kandidat `siblingScopeWhere(...)`.
3. **„Ziel-Collection/Parent existiert im Team & nicht gelöscht" + `canAccessCollection`-Guard** stark dupliziert zwischen `copyDocument` (L1213–1241) und `moveDocument` (L1407–1438). → gemeinsamer `assertMoveTarget(...)`.
4. **Magische Spacing-Konstante `1000`/`+1`** verstreut (L569, L1152, L1272, L1623, L1706, L1712); nur `REINDEX_THRESHOLD` ist benannt. → benannte Konstanten.

---

## 5. Sicherheits-Befunde (bei der Analyse aufgedeckt — unabhängig vom Refactor zu beheben)

> Alle raw-SQL-Stellen (rekursive CTEs in `listActiveDescendantIds`/`isAncestor`, das CASE-Update in `renumberSiblings`) nutzen **gebundene Parameter**, kein `sql.raw` — **keine Injection-Fläche gefunden.** Positiv.

| ID      | Severity                     | Befund                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D-1** | **HIGH (bestätigt)**         | **`reorderDocument` hat keine Per-Resource-Authz — und der Route kompensiert NICHT.** Service: rohe `teamId`, kein `ServiceActor`, kein `assertResourceAccess`. Route `documents.reorder/+server.ts` prüft **nur** die Capability `can(cu, 'document.create')` (globale Member-Fähigkeit), **keine** ACL auf das konkrete `id`. Damit kann jedes Mitglied mit `document.create` **beliebige** Team-Dokumente verschieben/umhängen — auch in restricted Collections ohne Write-/Read-ACL. „Capability allein = IDOR" (policies/CLAUDE.md). `moveDocument` (Service **und** Route) macht es korrekt mit `assertResourceAccess` (F-06-011) — `reorderDocument` ist die Lücke. Fix: Signatur auf `ServiceActor` + `assertResourceAccess(..., 'write', { capability: 'document.create' })`; idealerweise mit dem Tree-Schnitt. |
| **D-2** | **MEDIUM**                   | **`updateDocument` spreizt `...input` ins `.set()`**, und `UpdateDocumentInput.lastModifiedById?` ist Caller-setzbar → „zuletzt geändert von"-Identität spoofbar (anders als `recordContentUpdate`/`renameDocument`, die aus `actor.userId` ableiten). Fix: `lastModifiedById` aus dem Input-Typ entfernen und serverseitig aus dem Actor setzen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **D-3** | **MEDIUM** (zu verifizieren) | **Trash-/Archive-/Sidebar-Reader ohne Restricted-Collection-Predicate.** `listDeletedDocuments`/`listArchivedDocuments`/`listSidebarDocuments` filtern nur team-scoped, **ohne** `resolveDocumentReadFilter` (das `listDocuments` sehr wohl nutzt). Mögliche Titel-Leakage aus restricted Collections an Mitglieder ohne Zugriff. Fix: dieselbe Read-Predicate-Linie anlegen wie `listDocuments`.                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **D-4** | **LOW**                      | **`findDocument` ohne Authz** (nur team-scoped, ohne `deletedAt`-Filter — liefert bewusst Trash/Archiv). Per Design ein „route-pre-gated by id"-Reader; kein Enumerationspfad, aber jeder neue Aufrufer muss die Autorisierung selbst sicherstellen. Dokumentieren, nicht ändern.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **D-5** | **LOW**                      | **`duplicateDocument` reindexiert keine Backlinks** (L1140–1158), `copyDocument` schon (A3-H-20). Korrektheits-Inkonsistenz: ein duplizierter Doc mit Wikilinks hat einen veralteten/fehlenden Backlink-Index.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **D-6** | **LOW**                      | **`persistContent` ohne teamId-Filter** (nur id+deletedAt) — Team-Isolation hängt an der vom Caller validierten id. Bewusst „primitive params", aber als einziger Body-Writer ohne Team-Scope notiert.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **D-7** | **INFO**                     | `purgeExpiredTrash` ist **global** (kein teamId) — Cron-Sweep, gewollt; Blast-Radius dokumentieren.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

---

## 6. Extraktions-Empfehlung (was, in welcher Reihenfolge, mit welchem Risiko)

Ziel `documents.ts < ~1700` ist mit **einem** Schnitt erreichbar; sinnvoll sind aber mehrere kohäsive Module, die die Datei auf **~1000** Zeilen Kern bringen. Reihenfolge nach Wert/Enabling/Risiko:

1. ✅ **`document-tree.ts`** (~360 Z., **zuerst** — löst die Cluster-Verflechtung): die Tree-Primitiven `listActiveDescendantIds`, `isAncestor`, `propagateCollectionToDescendants`, `renumberSiblings` **plus** die Operationen `moveDocument`, `reorderDocument`. `deleteDocument` (bleibt im Kern) importiert `listActiveDescendantIds`, `copyDocument` importiert `isAncestor` von hier. **Gleichzeitig D-1 fixen** (reorderDocument auf ServiceActor+assertResourceAccess) und intern `reorderDocument` in into/before-after splitten (SoC). Risiko: mittel (dichtester Code, aber eigenständig + gut testbar; Tests bestehen). → ~1500. **Erledigt** (`028346a`): 465 Z. neues Modul, D-1 geschlossen, documents.ts → 1464.
2. ✅ **`document-queries.ts`** (~240 Z.): der ganze Read-Cluster + `buildActiveDocumentsWhere`/`buildCursorWhere` + Read-Typen. Größter sauberer Gate-Gewinn. **Achtung:** Soft-Delete-Gate scannt die neue Datei → `deletedAt`-Filter mitnehmen; **D-3 beim Umzug** mit schließen. `findDocument` hat 15 Importstellen → mechanische Import-Updates (kein Re-Export-Barrel; das Projekt verbietet Barrels für interne Module). Risiko: niedrig (reine Reads), aber breite Import-Churn. → ~1260. **Erledigt**: 498 Z. kohäsives Read-Modul (Count/Sidebar/List/Paginated/Trash/Archive/Find/Children), D-3 geschlossen (`resolveDocumentReadFilter` in den Sidebar-/Trash-/Archive-Readern), `findDocument`-No-Authz-Vertrag (D-4) am Modul dokumentiert, ~22 Importstellen umgehängt, documents.ts → 959.
3. ✅ **`document-copy.ts`** (~185 Z.): `duplicateDocument` + `copyDocument` (importiert `isAncestor` aus document-tree). **D-5 mitfixen.** Risiko: niedrig. → ~1075. **Erledigt**: 258 Z. kohäsives Copy-Modul (geteilter read+create-Authz-Vertrag dokumentiert), D-5 geschlossen (`duplicateDocument` indiziert jetzt die Backlinks der Kopie — vorher übersprungen) inkl. neuem Regressionstest in `backlinks.test.ts`, documents.ts → 735.
4. ✅ **`document-cleanup.ts`** (~22 Z.) + **`document-breadcrumb.ts`** (~85 Z.): triviale, koppungsfreie Schnitte. Risiko: minimal. → ~970. **Erledigt**: `document-cleanup.ts` (47 Z.) bündelt die **einzigen** echten `db.delete(documents)`-Aufrufe (permanentlyDelete/emptyTrash/purgeExpiredTrash) als isolierte, irreversible Hard-Deletion-Verantwortung; `document-breadcrumb.ts` (121 Z.) löst zusätzlich die in §3 bemängelte Verschränkung — die Collection-Crumb-Auflösung steckt jetzt in `resolveCollectionCrumb`, sodass der Parent-Walk als Walk lesbar bleibt (Verhalten identisch). documents.ts → **598**.

Nach jedem Schritt: eigener gated Commit, `--write` der File-Size-Baseline **nach unten**, volle Suite. So sinken die in H-3 hochgesetzten Ceilings real.

---

## 7. Was bewusst NICHT extrahiert wird

- **Content-Save-Trio** (`persistContent`/`recordContentUpdate`/`saveDocumentContent`): der einzige Body-Schreibpfad, eng mit Collab-Store + Body-Command-Port verzahnt — bleibt zentral und zusammen. Verschieben erhöht nur die Koordinationsfläche.
- **`createDocument`** + **Lifecycle** (delete/restore/archive/unarchive/togglePublish) + **Metadata** (update/rename): der eigentliche „Document-Core CRUD + Lebenszyklus". Klein, zentral, hohe Konsumentenzahl — bleibt der Kern von `documents.ts`. (Interne SoC-Zerlegung von `createDocument` optional, aber kein eigenes Modul.)
- **Kein Re-Export-Barrel** zur Bequemlichkeit — Importe direkt auf die neuen Module zeigen (Projektregel).

---

## 8. Fazit

Die Datei ist **nicht** chaotisch gewachsen: die Cluster sind real und der Aufrufgraph flach. Der Monolith-Charakter kommt von **drei** großen, eigenständigen Clustern (Tree/Ordering ~360, Read ~240, Copy ~185), die sich sauber herauslösen lassen — die einzige Verflechtung sind drei Tree-Primitiven, die ein `document-tree.ts` zentralisiert. Reihenfolge `tree → queries → copy → cleanup/breadcrumb` bringt `documents.ts` von 1877 auf ~970 Zeilen, senkt die File-Size-Baselines real und ist je Schritt risikoarm + testgedeckt.

> **Umsetzung abgeschlossen** (alle vier Schritte): `documents.ts` 1877 → **598** Zeilen
> (deutlich unter dem ~970-Richtwert, weil die Module kohäsiver geschnitten wurden als
> grob geschätzt). Fünf neue Module: `document-tree.ts` (465), `document-queries.ts` (498),
> `document-copy.ts` (258), `document-breadcrumb.ts` (121), `document-cleanup.ts` (47).
> `documents.ts` ist jetzt der reine Document-Core (CRUD + Lebenszyklus + der CRDT-
> Content-Schreibpfad). Security-Befunde **D-1/D-2/D-3/D-5 geschlossen** und je beim
> zugehörigen Schnitt getestet; D-4 (findDocument no-authz) ist dokumentierter Vertrag,
> D-6/D-7 sind bewusst belassen (siehe Befundliste). File-Size-Baseline bei jedem Schritt
> real nach unten gezogen, volle Server-Suite nach jedem Commit grün.

**Unabhängig vom Refactor** sollten die Security-Befunde adressiert werden — vor allem **D-1 (reorderDocument-Authz)** und **D-3 (Restricted-Collection-Predicate in Trash/Archive/Sidebar)**; D-1 lässt sich beim Tree-Schnitt direkt mitziehen. _(Erledigt — siehe Umsetzungs-Hinweis oben.)_
