# Design- & Threat-Doc: Editor-Body über Yjs-only, `documents.content` als reine Projektion (Stufe 2+3)

- **Datum:** 2026-06-28
- **Status (2026-06-28, aktualisiert):** **Block abgeschlossen bei S2.1.** S2.1 (content = einziger
  Projektions-Writer, `recordContentUpdate` metadata-only) + S3.1 (`recordCollabBodyMetadata`-Helper, additiv)
  sind auf `dev`. **S3.2 + S3.3 werden NICHT isoliert umgesetzt**, sondern in den Option-C-Workstream gefaltet
  (`audit/2026-06-28-collaborative-history-requirements.md`, §6a) — Begründung: Robustheit (Editor-Dual-Pfad =
  Datensicherheitsnetz), null Nutzerwert isoliert, Vermeidung doppelter Kernpfad-Arbeit, Security-Fläche. Das
  transiente `documents.content`-Divergenz-Restrisiko ist dort als bewusst akzeptiert dokumentiert.
- **Bezug:** Folgeschritt zu `audit/2026-06-27-mcp-collab-write-yjs-design.md` (§6 Stufe 2+3). PR A + B1 +
  auth-unify + B2 + Security-Review sind auf `dev`. Dies ist der letzte, sensibelste Block.
- **Leitplanke:** Der tippende Nutzer darf **nichts** verlieren und keine Verhaltensänderung spüren. Kein
  „20 Features brechen". Maximale Umsicht, gateter Cutover, jederzeit reversibel.

> **Scope-Abgrenzung (2026-06-28):** Dieser Block lässt das **Revisions-Modell unverändert** (gleiche Drossel/
> Cap/Snapshot-Semantik) und attribuiert collab-Edits an den letzten Writer (`store`-Payload `lastContext.user`,
> `null` nur als Fallback). Die _richtige_ „wer hat was wann"-Historie (Yjs-Update-Log + wiederherstellbare
> Punkte) ist bewusst **separat** als Anforderungsdokument festgehalten:
> `audit/2026-06-28-collaborative-history-requirements.md` (Entscheidung: Option C, eigener Workstream nach S3).

---

## 1. Ziel / Endform

Genau **ein** Schreiber pro Concern, der Editor-Body-Dual-Writer und die Revisions-Race endgültig weg:

- **`yjsDocuments.state` (CRDT)** = alleiniger Body-Eigentümer (gilt schon).
- **`documents.content`/`text`** = **reine Projektion**, geschrieben **ausschließlich** von `persistContent`
  (heute schon der einzige content-Writer-Helper — aber `saveDocumentContent`/`recordContentUpdate` schreiben
  content noch _mit_; das wird entkoppelt).
- **Editor schreibt Body nur über Yjs/WS.** Der debounced HTTP-Body-Save (`documents.update` mit `content`/
  `text`) entfällt; `documents.update` trägt nur noch **Nicht-Body-Metadaten** (Title, Emoji, Layout/fullWidth).
- **`revision`/Snapshot/Backlinks** = Consumer eines **`document.body-changed`-Events**, das nach dem
  persistierten `store` aus dem **real persistierten** Body abgeleitet wird — nicht mehr synchroner Co-Write
  des Editor-HTTP-Saves.

## 2. Aktueller Stand (nach B1/B2) — was noch unsauber ist

1. **`documents.content` hat zwei Schreiber:** der `store`-Hook (`mirrorYStateToDocumentContent` →
   `persistContent`) **und** `saveDocumentContent`→`recordContentUpdate` (Editor-HTTP-Save + Port). Letzterer
   schreibt content/text _zusammen_ mit revision/snapshot/backlinks.
2. **Editor-Body-Dual-Write:** Client sendet Body parallel über Yjs/WS **und** debounced an `documents.update`
   (`documentSave.svelte.ts`). Die beiden sind ungekoppelt (unterschiedliche Debounces).
3. **Revisions-Race:** der Mirror bumpt `revision` bewusst nicht; nur der HTTP-Save tut es. Reine Yjs-Edits
   ohne HTTP-Save erzeugen stille Revisions-/Snapshot-Lücken.

## 3. Zielarchitektur (Datenfluss)

**Editor-Edit (tippen):**

```
Client → Yjs/WS → Hocuspocus (debounced store)
  store-Hook:  persistYState(binär)  +  persistContent(Projektion: content/text)  +  emit document.body-changed
  body-changed-Consumer (App-Prozess, system-scoped, idempotent):
     revision-Bump + throttled Snapshot + updateDocumentLinks — aus dem GERADE persistierten content
```

**Externer Write (MCP/REST via Port):** `applyBodyCommand` → `transact` → Dual-Flush `persistYState` +
`persistContent` → **emit document.body-changed** (statt heute synchron `recordContentUpdate`). Read-your-Writes
(C6) bleibt durch das **synchrone** `persistContent` erhalten; revision wird async (unkritisch, C7: kein Client
trackt sie).

**`documents.update` (Editor-Metadaten):** nur noch Title/Emoji/fullWidth — Body-Felder werden serverseitig
**abgelehnt/ignoriert** (defense-in-depth, falls ein alter Client noch content sendet).

## 4. Migrationsplan — gestuft, ohne kaputten Zwischenzustand

Reihenfolge so, dass **jeder** Commit für sich lauffähig + verhaltensgleich ist, bis der finale Cutover bewusst
umschaltet.

- **S2.1 — `recordContentUpdate` von content entkoppeln (intern, verhaltensgleich).** `recordContentUpdate`
  schreibt künftig **nur** Metadaten (revision/snapshot/backlinks). `saveDocumentContent` ruft erst
  `persistContent(content/text)` **dann** `recordContentUpdate(metadata)` — gleiche Felder, gleiche tx, gleiches
  Ergebnis. Der Port macht dasselbe (er hat den Dual-Flush schon). Damit ist `persistContent` der **einzige**
  content-Writer. Kein externes Verhalten ändert sich. ✅ getestet durch bestehende Suiten.

- **S3.1 — `document.body-changed`-Event + Consumer (additiv, noch nicht scharf).** Neuer Event-Typ + Consumer,
  der `recordContentUpdate`(metadata-only) aus dem persistierten content ableitet. Idempotent + per-`documentId`
  serialisiert. **Noch nicht** vom store-Hook/Port emittiert — nur Code + Tests. Kein Verhalten ändert sich.

- **S3.2 — Cutover hinter Flag `collabBodyProjection` (der einzige riskante Schritt).** Ein Config-Flag
  schaltet **atomar** um:
    - **OFF (Default, heutiges Verhalten):** Editor sendet Body an `documents.update`; metadata kommt vom
      HTTP-Save; store-Hook spiegelt nur content (kein Event).
    - **ON (Zielform):** Editor sendet **keinen** Body mehr (nur Metadaten); store-Hook **und** Port emittieren
      `body-changed`; der Consumer macht revision/snapshot/backlinks; `documents.update` ignoriert Body-Felder.
      Flag erlaubt Rollout + **sofortigen Rollback ohne Deploy**. Nach stabilem Betrieb wird der OFF-Pfad (und der
      Editor-HTTP-Body-Save) in einem Folge-PR entfernt.

- **S3.3 — Cleanup.** OFF-Pfad + toter Editor-HTTP-Body-Save entfernen, Flag ausbauen.

**Warum Flag und nicht ein Big-Bang-PR:** der Cutover entfernt den zweiten Persistenz-Pfad (HTTP-Save) des
Editors. Geht etwas schief (Yjs-Persistenz-Lücke, Event-Consumer-Bug), wäre das **Datenverlust beim tippenden
Nutzer** — der teuerste Fehler. Ein Flag macht den Schritt in Prod reversibel, ohne auf einen Revert+Deploy
angewiesen zu sein. Das ist Risiko-Management, kein „halbgar" — der OFF-Pfad wird in S3.3 gelöscht.

## 5. Threat-Model

Der Block hat **kaum neue klassische Angriffsfläche** (kein neuer Endpoint, keine neue Auth, kein externer
Input-Pfad — `body-changed` ist rein intern, der Schreib-Authz passiert weiterhin vorgelagert am Yjs-Socket
bzw. am Port). Die realen Risiken sind **Datenintegrität**:

| #   | Bedrohung                                                                                                                                     | Auswirkung                                                   | Mitigation                                                                                                                                                                     |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T1  | **Datenverlust tippender Nutzer** beim Entfernen des HTTP-Save-Pfads (Yjs nicht rechtzeitig persistiert, z. B. Tab-Close im Debounce-Fenster) | Verlorene Edits                                              | Flag-Cutover (T-reversibel); **Yjs-Flush on pagehide** als Ersatz für den heutigen sendBeacon-HTTP-Save; `maxDebounce` prüfen; E2E „tippen → sofort schließen → Inhalt da"     |
| T2  | **`body-changed`-Event geht verloren** (Crash zwischen `store` und Consumer; kein Subscriber)                                                 | content frisch, aber revision/snapshot/backlinks frieren ein | Consumer idempotent + bei jedem `store` neu ableitbar (selbstheilend beim nächsten Edit); optional Reconcile-Job; Event-Emit im selben Pfad wie der schon-persistierte content |
| T3  | **Doppelter `revision`-Bump** im Cutover-Fenster (HTTP-Save **und** Consumer aktiv)                                                           | Revisions-Sprünge, doppelte Snapshots                        | Flag schaltet **atomar** (entweder HTTP-Save-Metadaten **oder** Consumer, nie beide); Test beider Flag-Zustände                                                                |
| T4  | **Kein revision-Bump** (beide Pfade aus)                                                                                                      | stille Revisions-Lücken (heutiger Bug, nur anders)           | derselbe Atomar-Flag-Test; Invariante „genau ein Metadaten-Schreiber je Flag-Zustand"                                                                                          |
| T5  | **Cross-Team-/falscher-Doc-Metadaten** durch den system-scoped Consumer                                                                       | Integritätsbruch / Leak                                      | Consumer ist strikt `documentId`-gebunden und team-scoped (liest die Doc-eigene teamId); kein user-Input steuert das Ziel; der Write war bereits autorisiert                   |
| T6  | **Snapshot-≠-Merge-Divergenz** (Snapshot aus Input statt aus gemergtem Body)                                                                  | irreführende Versionshistorie                                | Consumer leitet aus dem **real persistierten** content ab (nach Merge) — fixt die in §7 des Vorgänger-Docs genannte Divergenz                                                  |
| T7  | **Stale-Backlinks/Suche** (async statt sync)                                                                                                  | Sekunden-Lag                                                 | bewusst akzeptiert (Blast-Radius-Analyse: lag-tolerant); content selbst ist via `persistContent` synchron frisch                                                               |

**Security-Notiz:** `documents.update` verliert den Body-Pfad — die Authz für Title/Emoji/Layout bleibt
unverändert. Body-Felder werden serverseitig ignoriert (kein neuer Schreibpfad). Keine neue externe Fläche.

## 6. Testplan (schwer, Kernpfad)

- **Editor-Regression (E2E, Pflicht):** schnelles Tippen; tippen → sofort Tab schließen → Reload → Inhalt da
  (T1); zwei Clients gleichzeitig → Merge, kein Reset; reiner Yjs-Edit ohne HTTP-Save → revision/snapshot ziehen
  über das Event nach (behebt die Race).
- **Flag beide Zustände:** OFF = heutiges Verhalten bit-genau (Regressionsschutz); ON = Zielverhalten; **kein**
  Doppel-/Null-Bump (T3/T4) in beiden.
- **Unit/Integration:** `recordContentUpdate` metadata-only verhaltensgleich (S2.1); `body-changed`-Consumer
  idempotent, team-scoped, throttled Snapshot, Backlinks; Read-your-Writes (C6) der 6 kritischen Reader bleibt.
- **Port/extern:** MCP/REST-Write → content sofort frisch (persistContent), revision via Event nachgezogen;
  bestehende B1/B2-Suiten bleiben grün.

## 7. Rollback

- S2.1/S3.1 additiv/intern → normaler Revert.
- S3.2 → **Flag auf OFF** (kein Deploy nötig). S3.3 erst nach belegter Stabilität; danach Revert = Flag+OFF-Pfad
  wiederherstellen.

## 8. Offene Fragen (vor Code klären)

1. **Flag-Mechanik:** globales Config-Flag (`config.ts`) reicht, oder pro-Team/gradueller Rollout nötig?
   Empfehlung: ein globales Flag, Default OFF.
2. **Yjs-Flush on pagehide:** Ersatz für den heutigen sendBeacon-HTTP-Save — der HocuspocusProvider muss vor
   Unload synchron flushen. Machbarkeit am Provider verifizieren, **bevor** S3.2 scharf geht (T1-kritisch).
3. **Consumer-Ausführung:** im `store`-Hook inline (einfach, im selben Prozess) vs. über BullMQ (durable, aber
   async + PII-in-Redis beachten). Empfehlung: inline im Hook (kein Body in Redis), idempotent + selbstheilend.
4. **`body-changed` vs. bestehendes `document.updated.debounced`:** zusammenführen oder getrennt? (Webhooks/
   Notifications hängen heute an `document.updated.debounced` aus `documents.update`.)
