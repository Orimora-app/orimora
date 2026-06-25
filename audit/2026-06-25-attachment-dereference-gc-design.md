# Design: Garbage Collection dereferenzierter Bild-Attachments (Mark-and-Sweep)

- **Datum:** 2026-06-25
- **Status:** UMGESETZT (Dry-Run). Sign-off erteilt: **C2** (Collab-Persistenz gehärtet),
  GRACE **48h**, Rollout per **Dry-Run** zuerst. Scharfschalten = `dryRun: false` im Cron
  (`cron.cleanup/+server.ts`), nachdem die geloggten `wouldDelete`-Counts ≥2 Wochen plausibel
  sind. Umgesetzt: C2-Mirror (`mirrorYStateToDocumentContent` in hocuspocus.ts `store`),
  GC (`sweepDereferencedAttachments` in services/attachment-gc.ts), Migration 0093
  (`attachments.unreferenced_since`), Cron-Step (dryRun), Tests grün.
- **Klassifizierung:** kritisch (Datenverlust-Risiko bei Fehlimplementierung)
- **Modell-Triage:** Design Opus; Implementierung Opus (Datenverlust-Pfad), Tests Sonnet
- **Bezug:** Folge-Arbeit zum Attachment-Lebenszyklus. Schwester-Fix (Team-Löschung leakt
  Dateien) ist bereits umgesetzt (`deleteTeam` räumt Storage best-effort nach Commit auf).

---

## 1. Problem

Ein Bild-Attachment gilt im Datenmodell als „lebendig", solange seine `documentId` auf ein
existierendes Dokument zeigt — **unabhängig davon, ob die Bild-URL noch im Content des
Dokuments vorkommt**. Entfernt ein Nutzer ein Bild im Editor (oder ersetzt es), bleibt die
`attachments`-Row mit gesetzter `documentId` bestehen. Damit greift **keiner** der
bestehenden Aufräummechanismen:

- `purgeOrphanedAttachments` (`services/attachments.ts:25`) findet nur Rows mit
  `documentId IS NULL` (Dokument permanent gelöscht).
- `reconcileOrphanedStorage` (`services/storage/reconcile.ts`) findet nur Storage-Objekte
  **ohne** DB-Row und läuft per Cron nur auf S3.

Ergebnis: Die Datei bleibt dauerhaft liegen, obwohl sie in keinem Dokument mehr referenziert
wird. Das ist der mengenmäßig größte Verursacher von totem Speicher und betrifft jedes
Deployment.

## 2. Bestandsaufnahme (verifiziert)

| Fakt                                                                                                               | Beleg                                                               |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Attachments-Verknüpfung: `documentId` FK `onDelete: set null`, `teamId` `cascade`                                  | `db/schema/attachments.ts:10-14`                                    |
| Bilder stehen als Image-Nodes mit `attrs.src = /uploads/attachments/<team>/<file>` im TipTap-JSON                  | `services/attachment-export.ts:41` (`collectLocalImageSrcs`)        |
| Wiederverwendbarer Walker zum Extrahieren lokaler Bild-Srcs existiert bereits                                      | `services/attachment-export.ts:41`, genutzt von Export + Git-Mirror |
| Revisionen speichern alten Content (`document_revisions.content`, jsonb), gepruned auf `maxRevisionsPerDocument`   | `db/schema/revisions.ts:17`, `services/documents.ts:809`            |
| `documents.content` wird **nur** über `saveDocumentContent` geschrieben (Client-REST debounced, MCP, v1)           | `services/documents.ts:702`, kein anderer Writer                    |
| Live-Collab persistiert nur den **binären** Yjs-State nach `yjsDocuments`, **nicht** `documents.content`           | `collaboration/hocuspocus.ts:421-450`                               |
| `fetch` bevorzugt **immer** den binären `yjsDocuments.state`, wenn vorhanden; `documents.content` ist nur Fallback | `collaboration/hocuspocus.ts:153-169`                               |

## 3. Ziel

Bild-Attachments, die in **keinem** lebenden Dokument und **keiner** aufbewahrten Revision
mehr referenziert werden, sollen automatisch gelöscht werden (DB-Row + physische Datei +
Quota-Freigabe) — **ohne** jemals ein Bild zu löschen, das noch irgendwo referenziert ist
oder werden könnte.

Leitprinzip für ein kritisches Feature: **fail-safe = nicht löschen.** Im Zweifel bleibt eine
Datei liegen (verschmerzbar, der nächste Lauf fängt sie). Eine fälschlich gelöschte Datei ist
irreversibler Datenverlust.

## 4. Gewählter Ansatz: Mark-and-Sweep, zwei Phasen

Ein periodischer GC im bestehenden `cron.cleanup` (`routes/api/admin/cron.cleanup/+server.ts`),
pro Team, mit einem `makeSystemActor(teamId)`-Kontext. Zwei Phasen gegen TOCTOU-Races:

1. **Mark:** Baue pro Team das **Referenz-Set** (alle aktuell referenzierten Bild-Srcs, s. §5).
   Für jedes Kandidaten-Attachment (`documentId IS NOT NULL`):
    - Src **im** Referenz-Set → `unreferencedSince = NULL` (falls gesetzt: Flag löschen).
    - Src **nicht** im Referenz-Set → `unreferencedSince = now`, falls noch NULL.
2. **Sweep:** Lösche Attachments mit `unreferencedSince` älter als `GRACE` (Vorschlag: 48h,
   d.h. über mehrere Cron-Läufe stabil unreferenziert) — Row + Datei + `forgetUpload`.

Das zwei-Phasen-Modell verlangt, dass ein Attachment über das **gesamte** Karenzfenster
hinweg in **mehreren** Läufen unreferenziert gesehen wird. Undo / Wiedereinfügen innerhalb des
Fensters setzt das Flag zurück → keine Löschung.

> Verworfen: (A) Sofort beim Speichern löschen — bricht Revisionen und Undo, racy.
> (B) Beim Speichern entkoppeln (`documentId=NULL`) + 7-Tage-Orphan-Purge — revision-blind,
> löscht Bilder, die eine Revision noch braucht.

## 5. Das Referenz-Set — der korrektheitskritische Kern

Das Referenz-Set MUSS **team-weit** gebildet werden (nicht pro „Eigentümer-Dokument"), weil:

- **R-4 Cross-Document-Referenzen:** Eine Bild-URL kann per Copy-Paste in ein anderes
  Dokument gelangen, oder `copyDocument` mit `includeChildren` kopiert Content, der dieselben
  URLs referenziert (kein Re-Upload). `attachments.documentId` zeigt weiter auf das Original.
  Ein per-Dokument-Check würde solche Bilder fälschlich löschen.

Das Set ist die Vereinigung der Bild-Srcs aus:

1. **Allen nicht-permanent-gelöschten Dokumenten** des Teams — inkl. **Papierkorb**
   (`deletedAt IS NOT NULL`) und **archivierten** (`archivedAt`). Begründung: Ein Dokument im
   Papierkorb ist wiederherstellbar; seine Bilder müssen überleben (R-3).
2. **Allen aufbewahrten Revisionen** (`document_revisions.content`) (R-2).
3. **Dem maßgeblichen Live-Content je Dokument** (R-1, s.u.).

Pro Dokument gilt: maßgeblicher aktueller Content = **decodierter `yjsDocuments.state`, falls
vorhanden**, sonst `documents.content`. Denn `fetch` bevorzugt den binären State; für jedes je
im Collab-Editor geöffnete Dokument ist `documents.content` potenziell veraltet.

### R-1 (KRITISCH): Yjs-State ist die Wahrheit, nicht `documents.content`

Würde der Sweep nur `documents.content` scannen, könnte er ein Bild löschen, das ein Nutzer
gerade im Live-Collab-State eingefügt hat, das aber noch nicht (oder nie) per debouncetem
Client-REST-Save nach `documents.content` geflossen ist → **Datenverlust**. Zwei Lösungswege
(Entscheidung beim Sign-off, §10):

- **C1 (selbst-enthaltend):** Der GC decodiert pro Dokument mit `yjsDocuments`-Row den binären
  State zu ProseMirror-JSON (`y-prosemirror` + `getEditorSchema`, wie in `hocuspocus.ts:172`)
  und läuft `collectLocalImageSrcs` darauf. Kein Eingriff in die Collab-Schicht; teurer Cron.
- **C2 (Härtung, empfohlen als Voraussetzung):** Collab-Persistenz so erweitern, dass beim
  `store`/Disconnect zusätzlich `documents.content` aus dem Yjs-State aktualisiert wird. Macht
  `documents.content` wieder kanonisch (nützt auch Export, Git-Mirror, Suche) und behebt einen
  latenten Staleness-Bug. Danach genügt dem GC `documents.content` + Revisionen (billig).
  Nachteil: Eingriff in den sensiblen Collab-Pfad.

Empfehlung: **C2 als Voraussetzung**, GC dann ohne Yjs-Decoding. Falls C2 nicht gewünscht,
**C1** als fail-safe Pflicht — niemals nur `documents.content`.

## 6. Weitere Edge-Cases / Risiken

- **R-5 TOCTOU (Scan vs. Einfügen):** Zwischen Mark und Sweep könnte ein Nutzer die URL neu
  referenzieren. Mitigation: zwei-Phasen + Karenz über mehrere Läufe (§4); der Sweep
  re-prüft die Referenz im selben Lauf unmittelbar vor dem Löschen.
- **R-6 Abgebrochene Uploads** (`documentId` gesetzt, nie in Content gelandet): werden korrekt
  nach Karenz aufgeräumt — gewünscht.
- **R-7 Quota:** Jede Löschung ruft `forgetUpload(db, url)` (wie `purgeOrphanedAttachments`),
  sonst leakt der `storage_objects`-Quota-Slot.
- **R-8 Performance:** Team-weiter Content-Scan (+ ggf. Yjs-Decode) ist der teuerste Teil.
  Mitigationen: nur laufen, wenn Kandidaten existieren (`documentId IS NOT NULL` UND
  `unreferencedSince` relevant); nur die `content`-Spalte selektieren; Srcs in ein `Set<string>`
  streamen statt allen Content im Speicher zu halten; im Daily-Cron off-peak; bei sehr großen
  Teams optional über Läufe verteilen. C2 eliminiert den Yjs-Decode-Kostenpunkt.
- **R-9 Failure-Ordnung:** Erst Datei löschen, dann Row. Wirft `storage.delete`, wird die Row
  **nicht** gelöscht (nächster Lauf wiederholt) — fail-safe, kein verwaister Storage-Eintrag
  ohne Row und umgekehrt. Best-effort, Fehler geloggt (kein PII).
- **R-10 Nur lokale Attachments:** `collectLocalImageSrcs` matcht nur `/uploads/attachments/`.
  Externe Bild-URLs (im Content per Link) haben keine Row und sind nicht betroffen.

## 7. Datenmodell-Änderung

Neue Spalte auf `attachments`:

```
unreferenced_since timestamptz NULL  -- gesetzt, wenn zuletzt unreferenziert gesehen; NULL = referenziert/unbekannt
```

Optionaler Index `attachments_unreferenced_since_idx` (partial, `WHERE unreferenced_since IS NOT NULL`)
für den Sweep-Scan. Migration **handgeschrieben** (NNNN.sql + Journal-Eintrag von Hand — kein
`drizzle-kit generate`), gemäß Projektregel.

## 8. Algorithmus (Pseudocode)

```
für jedes Team:
  actor = makeSystemActor(teamId)
  refSet = Set<string>()

  // (1) aktueller Content je Dokument (binär bevorzugt — R-1), inkl. Trash/Archiv
  für jedes doc in documents WHERE teamId = team (KEIN deletedAt-Filter):
     content = decode(yjsState[doc.id]) ?? doc.content     // C1; bei C2 nur doc.content
     refSet.addAll(collectLocalImageSrcs(content))

  // (2) Revisionen
  für jede rev in document_revisions WHERE teamId = team:
     refSet.addAll(collectLocalImageSrcs(rev.content))

  // (3) Mark
  für jedes att in attachments WHERE teamId = team AND documentId IS NOT NULL:
     if att.url in refSet:  setze unreferencedSince = NULL (falls != NULL)
     else:                  setze unreferencedSince = now (falls NULL)

  // (4) Sweep (fail-safe: Referenz unmittelbar re-prüfen)
  für jedes att WHERE teamId = team AND unreferencedSince < now - GRACE:
     if att.url in refSet: continue            // Race: referenziert -> Flag clear, nicht löschen
     storage.delete(keyFromUrl(att.url))        // wirft -> Row NICHT löschen
     forgetUpload(att.url)
     delete attachment row
```

## 9. Wo es läuft

Neuer Schritt in `cron.cleanup/+server.ts`, nach `purgedAttachments`. Eigene Service-Funktion
`sweepDereferencedAttachments(db)` in `services/attachments.ts`. Iteriert Teams (oder nimmt
`teamId`), nutzt `collectLocalImageSrcs`. Backend-agnostisch (lokal + S3) über `getStorage()`.

## 10. Offene Entscheidungen (Sign-off)

1. **R-1-Strategie:** C2 (Collab-Persistenz härten, dann billiger GC) **[empfohlen]** vs. C1
   (GC decodiert Yjs-State, kein Collab-Eingriff). Diese Wahl bestimmt Umfang und Risiko.
2. **GRACE-Fenster:** Vorschlag 48h. Muss ≥ 2 Cron-Intervalle sein.
3. **Rollout:** Erst **log-only/dry-run** (nur zählen + loggen, nicht löschen) für 1–2 Wochen,
   Metrik beobachten (`would_delete`-Count), dann scharf schalten. **[empfohlen]**
4. Team-Iteration vs. globaler Scan bei der Cron-Verdrahtung.

## 11. Testplan

- `collectLocalImageSrcs`: bereits getestet; ggf. Nested/verschachtelte Nodes ergänzen.
- Sweep-Unit/Integration:
    - Bild in keinem Dokument/Revision → nach Karenz gelöscht (Row + `storage.delete` aufgerufen + `forgetUpload`).
    - Bild nur in einer **Revision** → NICHT gelöscht.
    - Bild nur im **Papierkorb-Dokument** → NICHT gelöscht.
    - Bild per Cross-Document-Referenz (anderes Doc) → NICHT gelöscht (team-weites Set).
    - Bild nur im **Yjs-State**, nicht in `documents.content` → NICHT gelöscht (R-1-Regression).
    - Karenz: frisch unreferenziert (< GRACE) → NICHT gelöscht; Flag-Reset bei Re-Referenz.
    - `storage.delete` wirft → Row bleibt (fail-safe), nächster Lauf wiederholt.
    - Quota: `forgetUpload` wird je Löschung aufgerufen.
- Migration: Spalte + (partial) Index legen sauber an; idempotenter Re-Run.

## 12. Zusammenfassung

Mark-and-Sweep mit team-weitem Referenz-Set und zwei-Phasen-Karenz ist der robuste Weg. Der
einzige echte Datenverlust-Vektor ist **R-1 (Yjs-State maßgeblich)** — der muss zwingend
adressiert werden (C2 empfohlen, sonst C1). Alles andere ist durch fail-safe Defaults
(im-Zweifel-nicht-löschen, Karenz über mehrere Läufe, Datei-vor-Row-Löschung, Dry-Run-Rollout)
abgedeckt.
