# Audit: Collaborative-History-Subsystem (Option C) — Security & Code-Quality

- **Datum:** 2026-06-28
- **Scope:** Das gesamte in dieser Session gebaute History-Subsystem (Phasen 1–7, Hard-Cut 6a/6b, Diff-Restore, per-Team-Retention) + Monolithen-Betrachtung von `documents.ts` und `doc/[id]/+page.svelte`.
- **Methode:** Drei parallele Audit-Agenten (Authz/IDOR/Validation · Daten-Integrität/DSGVO · Code-Quality/Monolith), **jedes kritische Finding anschließend manuell am Code verifiziert** (file:line). Severity nach Impact, nicht Aufwand.
- **Anlass:** Nach der versehentlichen Entfernung der reichen Diff-Ansicht im Hard-Cut bewusst kritisch und umfassend — inkl. selbstkritischer Prüfung der Datei-Größen-Baseline-Integrität.

## Severity-Taxonomie

HIGH = funktionaler Bruch / Sicherheitslücke mit realem Impact · MEDIUM = echtes Problem, begrenzter/bedingter Impact · LOW = Härtung/Korrektheit am Rand · INFORMATIONAL = Hinweis/Doku.

## Findings-Übersicht

| ID   | Titel                                                                                                   | Severity | Status                   |
| ---- | ------------------------------------------------------------------------------------------------------- | -------- | ------------------------ |
| H-1  | History/Checkpoint-Read nutzte `assertResourceAccess('read')` → bricht Lesen für Nicht-Owner-Mitglieder | HIGH     | **Fixed**                |
| H-2  | Monolith `documents.ts` 1877 Z. — §12a-Ziel (<1700) verfehlt                                            | HIGH     | Open (Plan)              |
| H-3  | Baseline-Integrität: `+page.svelte`-Ceiling angehoben; zwei >500-Dateien grandfathered                  | HIGH     | Open (eingestanden)      |
| M-1  | Dual-Flush nicht atomar (`persistYState` außerhalb der Tx)                                              | MEDIUM   | **Fixed**                |
| M-2  | DSGVO-Export lässt nutzer-authored Historie + Checkpoints aus (Art. 15/20)                              | MEDIUM   | **Fixed**                |
| M-3  | Replay ohne `try/catch` → eine korrupte Zeile bricht die ganze Rekonstruktion (T-C-8)                   | MEDIUM   | **Fixed**                |
| M-3b | Append-Zeit-Validierung der Update-Dekodierbarkeit (T-C-8, zweite Hälfte) fehlt                         | MEDIUM   | **Fixed**                |
| M-4  | Überdimensionierte Delta stallt History-Capture dauerhaft (still, ohne Metrik)                          | MEDIUM   | **Fixed**                |
| M-5  | Toter `fromMarkdown`/`toMarkdown`-Pfad (Hot-Path-Verschwendung)                                         | MEDIUM   | **Fixed**                |
| M-6  | Diff-Highlighting bricht über Block-Grenzen (annotate-then-render)                                      | MEDIUM   | Open                     |
| M-7  | Diff-Render ohne Fehlerbehandlung → Endlos-Spinner                                                      | MEDIUM   | **Fixed**                |
| L-1  | Gleichzeitige Capture: Doppelzählung/Fehlattribution (Inhalt korrekt, Blame unzuverlässig)              | LOW      | Open                     |
| L-2  | Doppelte Snapshots bei gleichem `up_to_seq` (kein Unique-Index)                                         | LOW      | Open                     |
| L-3  | Junger Checkpoint verschiebt das Retention-Fenster um ein Intervall                                     | LOW      | Open                     |
| L-4  | Unbegrenzte Replay-Kosten, falls Snapshotting dauerhaft scheitert (keine Metrik)                        | LOW      | Open                     |
| L-5  | Fehlende Direkt-Tests für `maybeCreateSnapshot` / `createSnapshotAtSeq`                                 | LOW      | Open                     |
| L-6  | Hardcodierte Farb-Fallbacks in `DocumentHistoryDiff.svelte` (legacy-geerbt, systemisch)                 | LOW      | Open                     |
| L-7  | `tablist`-a11y unvollständig (kein `aria-controls` / `role=tabpanel`)                                   | LOW      | Open                     |
| I-1  | Checkpoint-not-found → 403 statt 404 (Enumeration-Konsistenz)                                           | INFO     | Open                     |
| I-2  | `historyDiff` `fromSeq`/`toSeq` unbeschränkt/ungeordnet (harmlos, team-scoped)                          | INFO     | Open                     |
| I-3  | `deleteCheckpoint` finaler DELETE nicht team-gepinnt (Defense-in-Depth)                                 | INFO     | Open                     |
| I-4  | `author_user_id onDelete set null` faktisch tot; Anonymisierung läuft anders                            | INFO     | Open (Doku)              |
| I-5  | TD-3 (attachment-gc history-Ref-Lücke)                                                                  | INFO     | Acknowledged (TECH-DEBT) |
| I-6  | `getTimelineDiff` `'lines'`-Zweig aus dem neuen UI vermutlich tot                                       | INFO     | Open                     |

---

## Security / Authorization

### H-1 — Read-Gate nutzte das falsche Helper (Fixed)

`getDocumentTimeline`, `getTimelineDiff` (`document-history.ts`) und `listCheckpoints`
(`document-checkpoints.ts`) riefen `assertResourceAccess(db, actor, …, 'read')`. `access-control.ts`
warnt explizit: dieser Helper _fail-closed_ bei `null`-ACL und versteckt damit **jedes Dokument in
einer unrestricted Collection vor Nicht-Eignern**. Effekt: die History/Diff/Checkpoint-Liste gab für
ganz normale Team-Mitglieder (die das Doc problemlos lesen) 403/404 zurück — die #1-Bugklasse des
Projekts (Broken Access Control), hier fail-closed, plus latentes Over-Grant-Risiko, falls
`getEffectiveDocumentPermission` je einen Team-Default-Fallback bekäme (dann Leak von Restricted-
Collection-Inhalt inkl. voller Diff-Bodies).

**Fix:** neuer DRY-Helper `assertDocumentReadableById` (access-control.ts) — fetcht das team-scoped,
nicht-getrashte Doc und ruft das restricted-collection-bewusste `assertDocumentReadable`. Alle drei
Read-Pfade umgestellt. Regressionstest ergänzt (`documents.history.routes.test.ts`: gleiches Team,
Nicht-Owner, unrestricted Collection → 200). Der Route-Test deckte vorher nur Owner+Fremder ab, daher
unbemerkt.

### I-1 — Checkpoint-not-found 403 statt 404

`document-checkpoints.ts` `requireCheckpoint` wirft `AuthzError` (→403). Der Rest des Subsystems
mappt „nicht im Team" auf 404. Kein echtes Leak (nicht-existent und fremd-Team liefern beide 403),
nur Inkonsistenz. **Fix-Vorschlag:** `AccessDeniedError('NOT_FOUND')` für einheitliches 404.

### I-2 — historyDiff-Seqs unbeschränkt/ungeordnet

`fromSeq`/`toSeq` sind `nonnegative()` ohne Obergrenze / ohne `from ≤ to`. Harmlos: Rekonstruktion
ist team-scoped auf das bereits autorisierte Doc, out-of-range clampt. **Fix-Vorschlag:**
`.refine(fromSeq ≤ toSeq)`.

### I-3 — deleteCheckpoint DELETE nicht team-gepinnt

`db.delete(documentCheckpoints).where(eq(id, cp.id))` — `cp` wurde unmittelbar davor team-scoped
geladen (`requireCheckpoint`), also beweisbar in-team. Nur Abweichung vom Belt-and-Suspenders-Muster.
**Fix-Vorschlag:** `eq(teamId)` ergänzen.

**Korrekt umgesetzt (verifiziert):** alle Write-Pfade zweischichtig (Capability `document.create` +
ACL, Capability vor Resource-Lookup, fail-closed); Restore write-gated **und** am Port re-autorisiert
(Defense-in-Depth, traut dem Caller nicht); Checkpoint-IDOR geschlossen (re-fetch + team-verify);
durchgängiges Team-Scoping; Zod auf jedem Endpoint; Append size-guarded.

---

## Daten-Integrität / DSGVO

### M-1 — Dual-Flush nicht atomar (Fixed)

`persistYState` (CRDT-State nach `yjs_documents`) lief **vor** der `db.transaction`, die
content+revision+history schrieb. Bei Tx-Fehler war der CRDT-State der Projektion/Historie voraus —
für rein extern (MCP/REST) editierte, nie wieder im Editor geöffnete Docs **dauerhaft** divergent.
**Fix:** `persistYState` in dieselbe Tx gezogen — alle vier Writes committen gemeinsam (L-AUDIT-1).

### M-2 — DSGVO-Export ohne Historie (Fixed)

`user-export.ts` (`collectUserExport`) exportiert documents/comments/audit/storage/… aber **nicht**
`document_updates` (author = user) oder `document_checkpoints` (created_by = user). Design §9 T-C-9 /
§10 versprechen die Einbeziehung. Es ist personenbezogener, dem Nutzer attribuierter Inhalt (Art.
15/20). **Fix:** Timeline-Metadaten der eigenen Bursts + rekonstruierte Checkpoint-Bodies + erstellte
Checkpoints in den Export aufnehmen (kein Roh-Yjs-Binär — nicht nutzer-sinnvoll).

### M-3 — Replay ohne try/catch (Fixed) / M-3b — Append-Validierung (Fixed)

`loadReconstructedDoc` rief `Y.applyUpdate` pro Zeile ohne `try/catch` — eine korrupte Zeile hätte
**alle** Rekonstruktion/Timeline/Diff/Restore (und via `getLoggedStateVector` auch den nächsten
Write) gesprengt (T-C-8 unerfüllt). **Fix (M-3):** Snapshot- und Per-Delta-Apply in `try/catch`,
korrupte Zeile wird übersprungen + geloggt (best-effort, Yjs-Apply ist idempotent/ordnungstolerant).
**Fix (M-3b):** `appendDocumentUpdate` validiert die Bytes jetzt vor dem Insert via `Y.decodeUpdate`
(try/catch → neue Failure-Reason `invalid`); der Port lässt den Write bei `invalid` fehlschlagen
(Rollback statt nicht-aufzeichenbarem Write), die Capture loggt + überspringt. Test ergänzt.

### M-4 — Oversized-Delta stallt Capture dauerhaft (Fixed: Sichtbarkeit)

`history-capture.ts` berechnet das Delta gegen den **Log**-State. Übersteigt der Live-`doc` das
Collab-Limit (8 MiB; der Store-Guard blockt nur das _Persistieren_, der Live-`doc` akkumuliert via
`maxPayload` weiter), wird die Delta dauerhaft `too_large` → Capture friert ein, während die Projektion
ggf. weiterläuft. Da Delta ≤ State, hilft **kein** Re-Base (ein Snapshot wäre ebenfalls > Limit) —
der Stall **ist** „Dokument über dem Collab-Größenlimit". **Fix:** den stillen Drop von `warn` auf
**`error`** eskaliert (vom Error-Tracker erfasst = Alerting-Pfad), in **beiden** Capture-Pfaden
(Store-Hook + Port), mit Doc/Origin/Limit-Kontext. **Offen (Enhancement):** dedizierter Prometheus-
Counter (bräuchte Bundle-Plumbing) und echte >8-MiB-Dokument-Historie (eigene Architektur-Frage).

### L-1 — Concurrent Capture: Doppelzählung/Fehlattribution

Port und Editor-Store-Hook diffen beide gegen `getLoggedStateVector` ohne Per-Doc-Serialisierung →
überlappende Deltas können doppelt geloggt und falsch attribuiert werden. **Inhalt bleibt korrekt**
(Yjs idempotent), aber Blame/`updateCount` unzuverlässig unter Gleichzeitigkeit. **Fix (optional):**
per-Doc-Advisory-Lock oder `doc.on('update', origin)`-Abo.

### L-2 — Doppelte Snapshots (Open)

`createDocumentSnapshot` hat kein Unique-Constraint/`onConflictDoNothing` auf `(documentId,
upToSeq)`; zwei gleichzeitige `maybeCreateSnapshot` können doppelt inserten → verzerrt die
`pruneBelow`-Positionswahl. **Fix:** Unique-Index + `onConflictDoNothing`.

### L-3 — Checkpoint verschiebt Retention-Fenster

`compactDocumentHistory` zählt in Schritt 2 **alle** Snapshots (inkl. der in Schritt 1 für
Checkpoints erzeugten). Ein junger Checkpoint im Tail-Fenster schiebt `pruneBelow` um eine Position →
ein Intervall weniger feingranular als konfiguriert. Kein unrekonstruierbarer Punkt. **Fix:** nur
Nicht-Checkpoint-Snapshots für die Floor-Wahl zählen.

### L-4 — Unbegrenzte Replay-Kosten bei Snapshot-Dauerfehler

`maybeCreateSnapshot` ist best-effort, Fehler werden geschluckt; scheitert Snapshotting dauerhaft,
wächst das Replay-Fenster unbegrenzt und jeder Write zahlt O(Updates). **Fix:** „Deltas seit letztem
Snapshot"-Metrik/Alert.

### I-4 — `onDelete set null` faktisch tot

Schema deklariert `set null` auf `author_user_id`, aber `deleteUserAccount` löscht die User-Zeile nie
hart (Anonymisierung in-place). Der FK feuert also nie; Anonymisierung passiert über den `leftJoin`
(`authorName='Deleted User'`). Kein PII-Leak — aber der Design-Kommentar ist irreführend. **Fix:**
Kommentar korrigieren; bewusst entscheiden, ob ein expliziter Erasure-Pass über die History-Tabellen
nötig ist.

**Korrekt umgesetzt (verifiziert):** Kompaktierungs-Invariante hält (jeder behaltene Punkt hat einen
Snapshot ≤ T mit nur behaltenen Deltas im Fenster; Checkpoint-at-Floor & `notInArray([])` korrekt
behandelt — manuell durchgerechnet); Rekonstruktion deterministisch & GC-unabhängig; Restore echt
append-only Merge; Team-Cascade über alle drei Tabellen; kein PII/Secret in Logs; `documentRevisions`-
Drop sauber (keine Runtime-Referenzen, FK war via 0088 schon weg, DR-9-Snapshot gated).

---

## Code-Quality / Monolith

### M-5 — Toter Markdown-Pfad (Fixed)

`getTimelineDiff` berechnete pro Inline-Diff zwei `tiptapJsonToMarkdown(before/after)` und schickte
sie mit; `DocumentHistoryDiff` destrukturierte `fromMarkdown`/`toMarkdown`, nutzte sie aber **nie**
(Split-View baut aus `parts`). **Fix:** end-to-end entfernt (Server-Funktion, `TimelineDiff`-Typ,
`HistoryDiff`-Client-Typ, Komponenten-Props, Page-Übergabe, ungenutzter Import). Spart 2 Serialisierungen
pro Diff auf dem Hot-Path.

### M-6 — Diff-Highlight bricht über Block-Grenzen (Open)

`buildAnnotatedMarkdown` umschließt einen ganzen add/remove-Run mit PUA-Markern, **dann** rendert
markdown-it, **dann** Marker→`<ins>/<del>`. Spannt ein geänderter Run eine Block-Grenze (z. B.
entfernter Absatz + Heading), entsteht ein in einem Block geöffnetes, in einem anderen geschlossenes
`<del>` — Browser korrigiert, Highlight bricht. Kein XSS (Escaping korrekt verifiziert). **Fix:**
Annotation pro Block splitten oder nur Inline-Level annotieren.

### M-7 — Diff-Render ohne Fehlerbehandlung (Fixed)

Der `$effect`-Render-IIFE hatte kein `try/catch`; ein markdown-it-Fehler ließ `renderReady` nie true
→ Endlos-Spinner. **Fix:** `try/catch/finally`; bei Fehler escaped Plain-Text-Fallback (Highlighting
via ins/del erhalten), `renderReady` immer gesetzt.

### H-2 — Monolith `documents.ts` (1877 Z., Ziel <1700)

Baseline ist **sauber** (nur geschrumpft: 2247→2004 via `document-revisions.ts`, →1877 via Snapshot-
Retirement). Aber das §12a-Ziel ist nicht erreicht — nach der einfachen Extraktion wurde gestoppt.
**Konkreter Extraktionsplan** (Reihenfolge nach Wert/Risiko):

1. **`document-move.ts`** (~410 Z.): `listChildDocuments`, `moveDocument`, `renumberSiblings`,
   `reorderDocument` (+`MoveDocumentInput`). Allein erreicht das Ziel → ~1465 Z.
2. **`document-copy.ts`** (~210 Z.): `duplicateDocument`, `copyDocument` (+`CopyDocumentInput`).
3. **`document-lifecycle.ts`** (~175 Z.): trash/archive/restore/permanent-delete/empty-trash/purge.
4. (optional) **`document-queries.ts`** (~400 Z.): die Read-Seite.

Beide ersten Schnitte sind kohäsiv und gering gekoppelt an den Content/Save-Kern.

### H-3 — Baseline-Integrität (eingestanden)

Selbstkritisch und transparent, weil vertrauensrelevant:

- **`+page.svelte`**: Ceiling 1732 → (6a) **1531** → (Diff-Restore) **1739** — **+208 über den eben
  gesetzten Floor und +7 über die Ausgangsgröße**. Mechanisch erlaubt (Hand-Reseed), aber genau die
  Form, die der Ratchet sichtbar machen soll. Der saubere Weg wäre gewesen, den Diff-Layer in eine
  Kind-Komponente zu extrahieren statt die Seite über ihren Floor zu blähen.
- **`DocumentHistoryDiff.svelte` (937)** + **`document-history.ts` (527)**: beide neue >500-Dateien
  wurden **grandfathered** statt gesplittet; erstere ist eine ~95%-Wiederauferstehung der zwei Commits
  zuvor „gelöschten" `DocumentRevisionDiff.svelte` (915) — der bei 6a gebuchte „Shrink" war also
  teilweise illusorisch.

**Remediation (vorgeschlagen, schließt H-3 ehrlich):**

- `DocHistoryDiffLayer.svelte` aus `+page.svelte` extrahieren (Diff-Layer-Markup + `diffReq`/`openDiff`/
  `openEntryDiff`/`openCheckpointDiff`/`closeHistoryDiff` + Layer-CSS) → Seite schrumpft real unter
  ihren alten Floor; Baseline danach _senken_.
- `document-history-snapshots.ts` aus `document-history.ts` abspalten (Snapshot/Compaction-Maschinerie
  ~290 Z.) → Append/Replay/Timeline-Log unter 500.

### L-5 — Fehlende Direkt-Tests

`maybeCreateSnapshot` (SNAPSHOT_EVERY-Trigger) und `createSnapshotAtSeq` (Checkpoint-Schutz) haben
keinen direkten Test ihrer Auslösebedingungen (indirekt über Kompaktierung abgedeckt). **Fix:**
gezielte Tests ergänzen.

### L-6 / L-7 — Hardcodierte Farb-Fallbacks · tablist-a11y

`DocumentHistoryDiff.svelte` (legacy-geerbt) hat ~26 `var(--token, #hex)`-Fallbacks und unvollständige
tablist-Semantik (kein `aria-controls`, Panels `role=region` statt `tabpanel`). Systemisch (andere
Panels ebenso); das **neu** geschriebene `DocumentHistoryPanel.svelte` ist token-sauber (0 Fallbacks).
**Fix:** opportunistisch.

### I-6 — `getTimelineDiff` `'lines'`-Zweig

Das neue UI fragt immer `'inline'` an; der `'lines'`-Default/-Zweig hat aus dem neuen UI evtl. keinen
Live-Caller. Vor dem Verrotten prüfen/entfernen.

---

## Empfohlene Reihenfolge (offene Punkte)

1. **H-3 + H-2** (Monolith/Baseline) — den Diff-Layer + Snapshots-Modul extrahieren, dann `documents.ts`
   via `document-move.ts` unter 1700. Schließt die Vertrauenslücke real.
2. **M-2** (DSGVO-Export) — Compliance-Pfad vervollständigen.
3. **M-4 / M-3b** (Capture-Stall-Robustheit + Append-Validierung) — Datenverlust-Vermeidung.
4. **L-2 / L-3 / L-1** (Snapshot-Unique-Index, Floor-Wahl, Blame-Serialisierung).
5. **M-6 / L-5 / L-7 / I-1..I-6** (Diff-Block-Highlight, Tests, a11y, Konsistenz-Politur).

## Modell-Triage

Strukturelle Refactors (H-2/H-3) und DSGVO (M-2): Opus. Mechanische Härtung (L-2, I-1/I-2/I-3, a11y):
Sonnet. Capture-Stall (M-4) braucht Reasoning → Opus.
