# Design + Threat Model: Kollaborative Dokument-Historie (Option C)

- **Datum:** 2026-06-28
- **Typ:** Design- + Threat-Doc (das WAS/WIE). **XL & sicherheitskritisch** (Inhalts-Historie + PII + Retention + Editor-Save-Pfad-Umbau) — **Sign-off abwarten, dann Code**.
- **Status:** **Signed off (Sebastian, 2026-06-28).** Entscheidungen 1–4 (§8/§6/§7/§10) bestätigt, inkl. §12a (Monolith-Reduktion mitziehen). **Umsetzung bewusst auf die nächste Session verschoben** (Kontext-Budget) — **Wiedereinstieg bei Phase 0 (Yjs-Spike)** vor dem Schema-Freeze.
- **Baut auf:** Anforderungen `audit/2026-06-28-collaborative-history-requirements.md` (Option C, R1–R8, offene Fragen) und dem Body-Write-Pfad mit **CRDT als alleinigem Body-Eigentümer** (`audit/2026-06-27-mcp-collab-write-yjs-design.md`, `audit/2026-06-28-editor-body-projection-design.md`). Faltet **L-AUDIT-1** (nicht-atomare Dual-Flush) mit ein.
- **Hinweis zu Yjs-APIs:** Konkrete Yjs-API-Signaturen unten sind **Design-Absicht** und vor Implementierung gegen die Yjs-Doku der gepinnten Version zu verifizieren (im Text als „⟂ verify" markiert). Keine API hier als gesichert annehmen, bevor geprüft.

---

## 1. Architektur-Überblick

Heute: `yjsDocuments.state` ist ein **einzelner, gesquashter** CRDT-State (kein Verlauf); `documentRevisions` sind gedrosselte (5 Min), gedeckelte (50, gepruned) Voll-Snapshots = nur Restore, kein Blame.

Option C ergänzt einen **append-only Update-Log**: jede persistierte Änderung wird als **Yjs-Update (Delta)** gespeichert, getaggt mit Autor + Zeit + Origin. Der gesquashte `yjsDocuments.state` bleibt als „schneller Live-Lade-State"; der Update-Log ist die **Historien-Wahrheit**. Periodische **Snapshots** machen Replay schnell (nächster Snapshot + Deltas statt Replay-from-zero).

Schlüssel-Voraussetzung (bereits erfüllt): **alle** Writer (Editor-WS, MCP, REST) gehen durch den CRDT → jeder Write erzeugt ein Yjs-Update mit Origin/Autor → der Log erfasst _alles_ mit korrekter Attribution, auch bei Gleichzeitigkeit (R5).

```
Writer (Editor/MCP/REST) → CRDT (Y.Doc) → doc.on('update', (delta, origin))
                                              │
                        ┌─────────────────────┼──────────────────────┐
                        ▼                      ▼                      ▼
              append document_updates   upsert yjsDocuments.state   project documents.content
              (delta + author + origin)  (squashed, live-load)       (search/export/GC — unverändert)
```

## 2. Datenmodell

**`document_updates`** (append-only Delta-Log — die Historie):
`id, document_id (FK→documents cascade), team_id (FK→teams cascade), seq (bigserial, monotone Ordnung pro Doc), update (bytea — Yjs-Delta), author_user_id (FK→users set null — DSGVO), origin (enum: 'editor'|'mcp'|'rest'|'restore'|'import'|'system'), created_at`.
Index: `(document_id, seq)`. Größen-Guard pro Update (Reuse `yjs-state-size-guard`).

**`document_snapshots`** (Kompaktierung für schnelles Replay + Restore-Anker):
`id, document_id, team_id, up_to_seq (bigint — Snapshot enthält alle Updates ≤ seq), state (bytea — Y.encodeStateAsUpdate), created_at`. Periodisch erzeugt (z. B. alle N Updates oder T Minuten); alte Updates ≤ ältester noch benötigter Snapshot können GC'd werden (N1).

**`document_checkpoints`** (benannte, wiederherstellbare Meilensteine — R4b):
`id, document_id, team_id, label, at_seq (bigint), created_by_id (FK→users set null), created_at`. Verweist auf einen Punkt im Log; der State wird bei Bedarf aus Snapshot+Replay rekonstruiert (kein doppelter Voll-State).

**`documentRevisions`** bleibt vorerst (Migration R6 → als initiale Checkpoints übernehmen, §11); der alte Drossel-/Prune-Schreibpfad (`recordContentUpdate`-Snapshot) wird durch den Update-Log **abgelöst**, nicht parallel weiterbetrieben.

## 3. Capture-Pfad (Attribution)

- Im Hocuspocus-Store-Hook (`onStoreDocument`) bzw. über `doc.on('update', (delta, origin) => …)` (⟂ verify Origin-Propagation) wird **jedes** Update angehängt. Der **Autor** kommt aus dem Connection-Kontext (`lastContext.user.id` — wie bei `recordCollabBodyMetadata` heute), **nie** client-geliefert (Threat T-C-3). Der **Origin** kommt aus dem Writer: Editor-Socket → `'editor'`; der Body-Command-Port setzt einen expliziten Origin (`'mcp'`/`'rest'`/`'restore'`) beim `transact`.
- **Debounce/Batching:** rohe Yjs-Updates sind pro Keystroke; wir **batchen pro Autor-Burst** (z. B. Updates desselben Autors innerhalb von ~2–5 s zu einem Log-Eintrag `Y.mergeUpdates` ⟂ verify), um Log-Inflation zu begrenzen, ohne Attribution zu verlieren. Genaues Fenster = offene Frage 3 (Granularität).
- **Atomicity (löst L-AUDIT-1):** Append(`document_updates`) + Upsert(`yjsDocuments.state`) + `persistContent`/Metadaten laufen in **einer** Transaktion — kein Partial-Apply mehr (der heutige Dual-Flush-Split entfällt).

## 4. Replay / Rekonstruktion (R2)

Zustand zu Punkt `seq=T`: nimm den jüngsten Snapshot mit `up_to_seq ≤ T`, `Y.applyUpdate` aller Updates `(up_to_seq, T]` auf eine frische `Y.Doc`, dann `yDocToProsemirrorJSON` → ProseMirror-JSON (N2: Snapshot+Fenster, nicht from-zero). **Yjs-GC-Konsequenz (wichtig, ⟂ verify):** für verlustfreie historische Rekonstruktion muss die Doc-seitige Garbage-Collection (`doc.gc`) ggf. **deaktiviert** sein bzw. wir rekonstruieren ausschließlich über den Update-Log (nicht über `Y.snapshot` am Live-Doc). Trade-off Storage ↔ Historientreue ist im Implementierungs-Spike zu messen.

## 5. Blame / Timeline (R3)

Aus benachbarten rekonstruierten Ständen wird der **Diff** gerendert (Wiederverwendung von `services/revision-diff.ts`). Timeline-Eintrag = ein gebatchter Log-Eintrag (Autor-Burst) mit Autor, Zeit, Origin, Diff-Vorschau. „Wer hat was wann" = Liste dieser Einträge, pro Autor filterbar.

## 6. Restore (R4) — Semantik

- **Wiederherstellbar auf:** (a) beliebigen Zeitpunkt/`seq`, (b) benannten Checkpoint.
- **Mechanik (Entscheidung):** Restore ist **append-only, nicht destruktiv**: der rekonstruierte Zielzustand wird als **neues Update** (Origin `'restore'`, Autor = ausführender User) auf den _laufenden_ CRDT angewandt (CRDT-Merge), **kein Hard-Reset**. Damit sehen gleichzeitige Editoren die Wiederherstellung live, die Historie bleibt lückenlos (man kann auch einen Restore wieder rückgängig machen). Offene Frage 5 (Merge vs Hard-Reset) → **Merge** als Default; Hard-Reset verworfen (würde konkurrierende Edits zerstören + die append-only-Garantie brechen).
- **Autorisierung (R7):** Ansehen = `read` auf das Doc, Restore = `write` — über die bestehenden Access-Control-Services (`assertResourceAccess`), nicht roh.

## 7. R8 — Editor-Body Yjs-only + zuverlässiger Unload-Flush

- Der **debounced HTTP-Body-Save** des Editors (`documents.update` + `sendBeacon` on pagehide) **entfällt**. `documents.content` wird reine Projektion mit **einem** Schreiber (dem CRDT-Mirror).
- Ersatz für das heutige Sicherheitsnetz: **`y-indexeddb`** (⟂ verify Integration) als client-seitige lokale Persistenz — überlebt Tab-Crash/Offline, synct bei Reconnect. Damit gibt es **kein Datenverlust-Fenster** mehr (T1 scharf gelöst, nicht nur mitigiert), ohne einen eigenen Beacon→Port-Flush bauen zu müssen.
- Das beseitigt zugleich die heute akzeptierte transiente `documents.content`-Divergenz (Client-View vs CRDT).

## 8. Entscheidungen zu den offenen Fragen (aus dem Anforderungs-Doc)

1. **Undo-Liste vs Historie:** **getrennt.** Client-`UndoManager` (Yjs) bleibt lokale Sofort-Undo; die server-seitige Historie ist der dauerhafte Blame/Restore-Layer. Keine gemeinsame Oberfläche im ersten Wurf.
2. **Unterteilung der Revisionen:** **feiner Log + benannte Checkpoints** (beides) — der Delta-Log ist die feine Wahrheit, Checkpoints sind die kuratierten Meilensteine.
3. **Timeline-Granularität:** **pro Autor-Burst** (gebatcht, Fenster konfigurierbar) — Balance Lesbarkeit ↔ Detail. (Genauer Wert im Spike.)
4. **Retention:** **konfigurierbar pro Team**, Default _zeit-/größenbegrenzt_ mit Kompaktierung (nicht „permanent unbegrenzt") — DSGVO-Datenminimierung schlägt unbegrenzte Nachvollziehbarkeit. Checkpoints überdauern die Delta-GC.
5. **Restore in aktiver Session:** **CRDT-Merge** (siehe §6), kein Hard-Reset.
6. **UI/UX:** Timeline-/Blame-Panel + Diff-Ansicht + Checkpoint-Verwaltung — eigener UI-Schritt nach dem Backend (analog E7).
7. **Migration der 50 `documentRevisions`:** als initiale **benannte Checkpoints** importieren (§11), dann den alten Snapshot-Schreibpfad abschalten.

## 9. Threat Model

| ID        | Bedrohung                                                              | Mitigation                                                                                                                                                              |
| --------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T-C-1** | Unbefugter Historien-**Lesezugriff** (Historie = Inhalt)               | Jeder Lese-/Diff-/Timeline-Pfad über `assertDocumentReadable`/Read-ACL, team-scoped; Listen über Access-Predicate.                                                      |
| **T-C-2** | Unbefugter **Restore**                                                 | `write`-ACL über `assertResourceAccess`; Restore ist append-only (rückgängig machbar, kein stiller Datenverlust).                                                       |
| **T-C-3** | **Attribution-Fälschung** (gefälschter Autor)                          | Autor stammt aus dem authentifizierten Connection-Kontext, **nie** aus Client-Payload. Origin serverseitig gesetzt.                                                     |
| **T-C-4** | **Storage-DoS** (unbegrenzter Log)                                     | Per-Update-Größen-Guard, Batching, Kompaktierung + Retention-GC; Backlog-Sichtbarkeit (analog queues A3-L-19).                                                          |
| **T-C-5** | **PII** in der Historie (gelöschter User, Autor-Bezug)                 | `author_user_id onDelete set null`; Account-Löschpfad (`account-deletion.ts`) zieht Historie mit (Anonymisierung); Retention-Policy. Inhalt folgt dem Doc-Lebenszyklus. |
| **T-C-6** | Restore als Vektor, gelöschten/sensiblen Inhalt zu **resurrektieren**  | Restore respektiert aktuelle ACL + Soft-Delete; Restore eines getrashten Docs ist kein Bypass (gleiche Gates wie heute).                                                |
| **T-C-7** | **Cross-Team-Leak**                                                    | Alles `team_id`-scoped; FKs cascade; keine team-übergreifende Query.                                                                                                    |
| **T-C-8** | **Replay-Korruptheit** (ein defektes Update bricht die Rekonstruktion) | Snapshots als Recovery-Anker; Update-Validierung (`Y.applyUpdate` in try/catch → ValidationError); Integritäts-Check beim Append.                                       |
| **T-C-9** | DSGVO-**Export** unvollständig                                         | Daten-Export bezieht die Historie/Blame des Nutzers ein; Lösch-/Export-Pfade beim neuen Feld mitgezogen.                                                                |

## 10. DSGVO / Retention (hart)

Historie = **Inhalt + Autor-PII**. `author_user_id onDelete set null`; Account-Löschung anonymisiert Autorschaft + entfernt/retentioniert gemäß Policy. **Retention konfigurierbar** (Default zeit-/größenbegrenzt). Keine PII in Job-Payloads/Logs (IDs statt Klartext). Export-Pfad einbezieht die Historie.

## 11. Migration

Bestehende `documentRevisions` (≤50/Doc) → einmaliger Job: je Revision einen **Checkpoint** + einen initialen `document_updates`-Eintrag (Voll-State als erstes Update) anlegen, damit Blame/Restore ab dem Migrationspunkt funktionieren. Danach den gedrosselten Snapshot-Schreibpfad in `recordContentUpdate` deaktivieren (durch den Log ersetzt). `documentRevisions`-Tabelle bleibt lesbar bis zur vollständigen Ablösung.

## 12. Yjs-APIs — vor Implementierung verifizieren (⟂)

`Y.encodeStateAsUpdate`, `Y.applyUpdate`, `doc.on('update', (u, origin) => …)`, `Y.mergeUpdates`, Update-Origins beim `transact`, `Y.encodeStateVector`/`Y.diffUpdate` (inkrementell), sowie die **GC-/Snapshot-Semantik** (`doc.gc`, `Y.snapshot`/`Y.createDocFromSnapshot`) und die Eignung von **y-indexeddb**. Ein kurzer **Spike** misst Storage-Wachstum (gc on/off), Replay-Performance (Snapshot-Intervall) und die Batch-Fenster — bevor das Schema final eingefroren wird.

## 12a. Modularität & Monolith (M-AUDIT-1 weiterführen — verbindlich)

Option C ist die **holistische Gelegenheit, den zweiten `documents.ts`-Schnitt** zu machen, den M-AUDIT-1 bewusst aufgeschoben hat (der Content-Write-/Snapshot-Cluster, Port-gekoppelt). Verbindliche Constraints:

- **Neue Logik in eigene Module**, nie in `documents.ts`: ein `services/document-history.ts` (Append/Replay/Blame/Restore/Checkpoints) bzw. `collaboration/history-*.ts` für den Capture-Hook. Re-Export-Muster wie bei `document-revisions.ts`, falls Importer es brauchen.
- **`documents.ts` schrumpft netto:** Der gedrosselte Snapshot-Schreibpfad in `recordContentUpdate` (Revisions-Write) wird durch den Append-Log **abgelöst** → diese Logik verlässt `documents.ts`. R8 entfernt den Editor-HTTP-Body-Save-Pfad → weiterer Wegfall. Der Content-Write-Cluster (`persistContent`/`recordContentUpdate`) wird dabei in die neue, kohäsive Struktur überführt statt in-place zu wuchern.
- **Budget-Guard:** Keine Phase darf `documents.ts` über die `lint:file-size`-Baseline wachsen lassen; das Gate erzwingt es. Ziel: `documents.ts` sinkt durch C **unter ~1700 Zeilen** (von heute 2004), nicht nur „nicht wachsen".
- **`document-revisions.ts`** (aus M-AUDIT-1) wird Teil der Migration (§11): es liest die Alt-Revisions, bis der Log sie als Checkpoints abgelöst hat — dann kann es schrumpfen/entfallen.

## 12b. Phase-0-Spike — Ergebnisse (verifiziert 2026-06-28, yjs 13.6.30)

Spike (`scratchpad/yjs-spike.cjs`) gegen die installierte yjs 13.6.30 — alle „⟂ verify"-Punkte bestätigt:

- **Origin-Propagation:** `doc.transact(fn, origin)` reicht den Origin an `doc.on('update', (u, origin) => …)` durch → Attribution (Autor/Quelle) trägt. ✓
- **Replay aus dem Log korrekt + GC-unabhängig:** Anwenden der Update-Sequenz auf eine frische `Y.Doc` rekonstruiert jeden Prefix-Stand exakt; der rekonstruierte Verlauf ist bei `gc:true`/`gc:false` identisch. **Konsequenz (Design-Verfeinerung zu §4): die Live-Hocuspocus-Doc behält GC `true`** — wir rekonstruieren über den **Update-Log** (frische Docs), nicht über `Y.snapshot` am Live-Doc. Kein Storage-Nachteil durch deaktiviertes GC.
- **`Y.mergeUpdates`:** batcht einen Burst verlustfrei (Anwenden des Merges == Einzeln-Anwenden), Ergebnis ≤ Summe der Einzel-Updates. → Autor-Burst-Batching trägt.
- **Snapshot-Anker:** `encodeStateAsUpdate(anchor)` + Fenster-Replay == Voll-Replay; ein Snapshot ist ein voll-anwendbares State-Encoding. → §4-Kompaktierungsmodell trägt.
- **Restore-als-Merge:** Zielzustand als **neues** Update (Origin `restore`) auf die laufende Doc → append-only + attribuierbar. → §6 trägt.
- **Storage-Signal:** 200 Keystroke-Updates = 3740 B roh vs. 215 B gesquashter State (~17×). → Batching + periodische Kompaktierung sind **Pflicht** (N1), nicht optional.

Offen für **Phase 5** (nicht in Node spike-bar): die reale `y-indexeddb`-Integration im Browser-Editor (Paket 9.0.12 ist installiert). Mechanik oben auf `Y.Text` verifiziert; die ProseMirror-Projektion (`yDocToProsemirrorJSON`) ist bereits in Produktion bewährt — die Update-Log-Mechanik ist Yjs-typ-agnostisch und gilt für die `XmlFragment`-Doc gleichermaßen.

## 13. Umsetzungs-Phasen (gated PRs, nach Sign-off)

0. **Spike** (Yjs-APIs/GC/Storage/Perf verifizieren; Schema final).
1. **Append-Log** (Schema `document_updates` + Capture im Store-Hook/Port, atomar mit dem bestehenden Flush; noch ohne UI) — Tests inkl. Attribution bei Gleichzeitigkeit.
2. **Snapshots + Kompaktierung + Retention-GC** (NFR Storage/Perf).
3. **Replay + Blame/Timeline-API** (read-ACL).
4. **Restore (Merge) + Checkpoints** (write-ACL, append-only).
5. **R8: Editor Yjs-only + y-indexeddb** (HTTP-Body-Save entfernen; T1 scharf lösen). **Hier** zusammen die E2E-Suite an die finale UI anpassen (TD-2 / Punkt 3).
6. **Migration** der `documentRevisions` + Abschalten des alten Snapshot-Pfads.
7. **UI** (Timeline/Blame/Diff/Checkpoints) + DSGVO-Export/Löschpfad.

## 14. Abgrenzung (Out of Scope)

- Cross-Doc-/Workspace-weite Historie, Merge-Konflikt-UI jenseits des CRDT, Multi-Replica-Sharding (Stufe 4 des Body-Write-Plans) — separat.
- Konkrete UI-Pixel-Designs (kommen in der UI-Phase).
