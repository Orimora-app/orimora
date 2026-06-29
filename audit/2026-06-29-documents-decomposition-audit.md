# Audit: Zerlegung von `documents.ts` — Code-Quality & Security

- **Datum:** 2026-06-29
- **Anlass:** Verifikation eines hochkritischen Refactorings — `src/lib/server/services/documents.ts`
  (1913 Z., 38 Exports) wurde in vier gated Schritten in fünf kohäsive Module zerlegt
  (`document-tree`, `document-queries`, `document-copy`, `document-breadcrumb`, `document-cleanup`),
  `documents.ts` → 598 Z. Commits `028346a`, `ba2d3a4`, `24ef7db`, `7de9b8f`.
- **Baseline (Pre-Stand):** Commit `023e9ce` (enthielt D-1/D-2/D-3 bereits).
- **Methode:** Mechanischer Per-Funktion-Körper-Diff (Pre vs. Post, kommentar-/whitespace-normalisiert)
    - drei unabhängige Prüf-Perspektiven (Verhaltensäquivalenz, Authz/Security, Import-Hygiene),
      deren Befunde am Code selbst nachverifiziert wurden. tsc/oxlint/yarn lint/build/volle Server-Suite
      (1578) bei jedem Schritt grün.

## Gesamturteil

**Die Zerlegung selbst ist sauber und verhaltensäquivalent — kein Regress.** Von 37 vergleichbaren
Symbolen sind 35 byte-identisch verschoben; die beiden Abweichungen sind die _deklarierten_
Änderungen (D-5-Fix in `duplicateDocument`, SoC-Extraktion in `getDocumentBreadcrumb`, nachweislich
verhaltensgleich). Kein Export verloren, keine WHERE-Bedingung/kein Filter/kein Default verändert,
keine verwaisten oder toten Importe, kein Import-Zyklus, kein Re-Export-Barrel.

**Das Audit hat jedoch eine präexistierende HIGH-Lücke aufgedeckt** (H-1), die beim genauen Lesen
der `document-cleanup`-Aufrufer sichtbar wurde. Sie wurde **nicht** durch die Zerlegung eingeführt
(der Pre-Stand `023e9ce` rief dieselben Funktionen identisch ungeprüft auf — die Zerlegung änderte
nur den Import-Pfad), ist aber real und live exploitierbar und sollte zeitnah geschlossen werden.

---

## HIGH

### H-1 — Trash-Route löscht Dokumente permanent ohne Autorisierung

- **Route:** `src/routes/(app)/trash/+page.server.ts:43-56` (Aktionen `purge`, `emptyTrash`)
- **Service:** `src/lib/server/services/document-cleanup.ts` (`permanentlyDeleteDocument`, `emptyTrash`)
- **Klasse:** Broken Access Control / IDOR + Privilege-Escalation (OWASP A01) — laut Projekt-CLAUDE.md
  die #1-Bugquelle.
- **Status:** ✅ **BEHOBEN** (siehe Remediation unten). **Präexistent** (identisch in `023e9ce`),
  nicht durch die Zerlegung verursacht.

Beide Aktionen autorisieren nur „eingeloggt": Das `(app)`-Layout (`+layout.server.ts:74`) prüft
ausschließlich `locals.user` (+ Onboarding-Redirect), und die Aktionen rufen direkt:

```ts
purge: await permanentlyDeleteDocument(locals.db, id, locals.user!.teamId!); // keine Capability, keine ACL
emptyTrash: await emptyTrash(locals.db, locals.user!.teamId!); // keine Capability, keine ACL
```

Zum Vergleich: Der **Soft**-Delete `deleteDocument` (documents.ts) verlangt
`assertResourceAccess(... 'write')` **und** `requireDestructiveCapability('document.delete_any')`.
Die `restore`-Aktion derselben Route ist über `restoreDocument(actor)` korrekt autorisiert. Nur die
beiden **irreversiblen** Lösch-Aktionen brechen aus dem Modell aus.

**Drei eigenständige Exploit-Pfade (je ein authentifiziertes Team-Mitglied mit beliebig niedrigen
Rechten, handgeschriebener POST):**

1. **IDOR + Privilege-Escalation:** Ein Viewer ohne `document.delete_any` löscht ein beliebiges
   Dokument seines Teams permanent — inklusive Dokumenten aus _restricted collections, die er nicht
   einmal lesen darf_. Der harte Delete verlangt weniger als der weiche.
2. **Löschen LEBENDER Dokumente:** `permanentlyDeleteDocument` filtert **nicht** auf
   `deletedAt IS NOT NULL` — `.where(and(eq(id), eq(teamId)))`. Die UI zeigt nur Trash, aber ein
   POST mit der ID eines _aktiven, publizierten_ Dokuments löscht es endgültig (kein Trash zur
   Wiederherstellung).
3. **Team-weite Zerstörung:** `emptyTrash` löscht den gesamten Team-Papierkorb permanent — jedes
   Mitglied kann das auslösen, auch für fremde restricted-collection-Dokumente.

Der Route-Kommentar („keep their teamId-only signature until Welle 4") schiebt nur die _Service_-
Signatur auf — die _Route_ hat keinen kompensierenden Check, anders als bei `restore`.

**Empfohlener Fix (Reihenfolge):**

1. `purge`: vor dem Löschen `assertResourceAccess(db, actor, {kind:'document', id}, 'write')` +
   `requireDestructiveCapability(actor, isOwner, 'document.delete_any', …)` — gleicher Maßstab wie
   `deleteDocument`.
2. `permanentlyDeleteDocument`: `deletedAt IS NOT NULL` erzwingen, damit nur echte Trash-Rows hart
   gelöscht werden können (schließt Exploit 2 strukturell, unabhängig von der Route).
3. `emptyTrash`: Capability `document.delete_any` (team-weite destruktive Aktion).
4. Sauberste Variante: Authz **in den Service** ziehen (actor-Signatur), damit keine künftige Route
   sie vergessen kann (genau der Fehler, der hier passiert ist).

**Remediation (umgesetzt):** Authz in den Service gezogen (actor-Signatur, Variante 4) —
`permanentlyDeleteDocument(db, actor, id)` macht jetzt `assertResourceAccess('write')` +
`requireDestructiveCapability('document.delete_any')` und löscht nur Rows mit
`deletedAt IS NOT NULL` (Exploit 2 strukturell geschlossen); `emptyTrash(db, actor)` verlangt
`document.delete_any` (kein Owner-Bypass). Die Trash-Route baut nur noch den Actor und mappt
`AccessDeniedError` via `mapAppError` (wie `restore`). Deny-Pfade getestet
(`document-cleanup.test.ts`: NO_CAPABILITY für Member ohne Cap trotz read_write-ACL, Live-Doc-Guard,
Owner- und delete_any-Erfolg, Tenant-Isolation bei `emptyTrash`).

> Security-Änderung → eigener PR mit `security:`-Label + zweiter Review-Durchlauf (CLAUDE.md).

---

## INFORMATIONAL

### I-1 — `purgeExpiredTrash` ist bewusst team-übergreifend (kein `teamId`-Filter)

`document-cleanup.ts` — einzige Query der neuen Module ohne `teamId`. Korrekt für den System-Cron
(einziger Aufrufer `api/admin/cron.cleanup/+server.ts:108`, hinter timing-safe `CRON_SECRET` +
Rate-Limit). **Empfehlung:** JSDoc explizit „SYSTEM-CRON ONLY — kein teamId-Scope" ergänzen, damit
kein künftiger Aufrufer sie versehentlich user-getriggert verwendet (latentes team-übergreifendes
Lösch-Risiko). **Status:** ✅ behoben — JSDoc-Warnung an `purgeExpiredTrash` ergänzt.

### I-2 — Trash-Lösch-Aktionen ohne Audit/Event

`purge`/`emptyTrash` emittieren weder Event noch Audit-Log für eine irreversible Aktion (anders als
`document.deleted` beim Soft-Delete). Sekundär; mit H-1 zusammen adressieren. **Status:** ✅ behoben —
`permanentlyDeleteDocument`/`emptyTrash` schreiben jetzt ein strukturiertes Audit-Log (`logger.info`
mit `documentId`/`teamId`/`actorId` bzw. `count` — nur IDs, kein PII). Event-Bus-Anbindung (Webhooks)
für Hard-Deletes bewusst nicht ergänzt (größerer Scope, kein aktueller Bedarf).

---

## Geprüft und in Ordnung (keine Findings)

- **Verhaltensäquivalenz:** 35/37 Symbole byte-identisch; die 2 Abweichungen sind D-5 (nur der
  `updateDocumentLinks`-Block ergänzt) und die `resolveCollectionCrumb`-Extraktion (alle drei
  `access`-Fälle nachgerechnet identisch, A3-M-17 + `MAX_DEPTH=10` unverändert). Alle 38 Exports
  vorhanden; `isAncestor` bewusst privat→exportiert (von `document-copy` benötigt).
- **Authz mutierender Funktionen:** `moveDocument`, `reorderDocument` (D-1, bereits im Pre-Stand),
  `duplicateDocument`, `copyDocument` — alle mit `assertResourceAccess`; `move`/`copy` zusätzlich
  Ziel-Collection via `canAccessCollection`. Die in `documents.ts` verbliebenen update/rename/delete/
  restore/archive/unarchive/togglePublish/saveDocumentContent unverändert mit ihren Checks.
- **`findDocument` (D-4):** No-Authz-Vertrag am Modul dokumentiert; alle client-rückgebenden Aufrufer
  legen eine eigene Read-Prüfung nach (Doc-Page `canReadDocument`, Export, v1 GET); Mutations-Routen
  nutzen das Ergebnis nur nach bereits autorisierter Mutation.
- **Read-Filter (D-3):** sidebar/deleted/archived/children/list/paginated/count wenden alle
  `resolveDocumentReadFilter` an; Tag-Filter über `EXISTS` (kein Join-IDOR).
- **Mandantentrennung:** `teamId` in jeder Query (Ausnahme I-1, beabsichtigt).
- **Injection:** rekursive CTEs + `CASE…END` in `renumberSiblings` nutzen gebundene Parameter
  (drizzle `sql`-Template, kein `sql.raw`); Cursor depth-capped + `UNION` gegen Zyklen.
- **Logging:** einzige Log-Zeile der neuen Module ist `logger.warn` mit nur `teamId` — kein PII/Token.
- **Import-Hygiene:** keine verwaisten/toten Importe, kein Zyklus (Graph: `documents`→`tree`,
  `copy`→`tree`; `tree` ist Blatt), kein Barrel, korrekte `vi.mock`- und Dynamic-Import-Pfade,
  tsc fehlerfrei.
