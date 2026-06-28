# Anforderungsdokument: Kollaborative Dokument-Historie (Yjs-Update-Log) + wiederherstellbare Punkte

- **Datum:** 2026-06-28
- **Typ:** Anforderungen (das WAS/WARUM). **Kein** Design — Architektur, Threat-Model und Migration folgen in
  einem eigenen Design-/Threat-Doc vor der Umsetzung (XL/sicherheitskritisch: Inhalts-Historie + PII + Retention).
- **Status:** Backlog. Bewusst **außerhalb** des laufenden Body-Projection-Blocks (Stufe 2/3) — sprengt dessen
  Scope. **Abhängigkeit:** baut auf dem CRDT-als-alleiniger-Body-Eigentümer auf
  (`audit/2026-06-27-mcp-collab-write-yjs-design.md`, `audit/2026-06-28-editor-body-projection-design.md`).
- **Entscheidung (Sebastian, 2026-06-28):** Option **C** — echte „wer hat was wann"-Historie **plus**
  wiederherstellbare Punkte. Nur so ist das Feature sinnvoll nutzbar. Undo-Liste und eine evtl. Unterteilung
  der Revisionen sind noch zu bestimmen (siehe offene Fragen).

---

## 1. Problem / Motivation

Das heutige `documentRevisions`-Modell ist **Versions-Historie / Restore-Punkte**, kein Audit-/Blame-Trail:

- **Voll-Content-Snapshots**, **gedrosselt** (≤1 / 5 Min / Doc), **gedeckelt** (50/Doc, älteste werden
  **gelöscht**), **ein Autor pro Snapshot** (last-writer).
- Damit ist „**wer hat wann welche Änderung gemacht**" weder vollständig (Drossel), noch dauerhaft (Prune),
  noch bei Gleichzeitigkeit korrekt (last-writer). Es beantwortet nur „spring auf einen früheren Stand".

Für ein kollaboratives Wissens-Tool ist das zu wenig: Nutzer wollen nachvollziehen, **wer** **was** **wann**
geändert hat — und gezielt zurückkehren können.

## 2. Vision (Option C)

Die **Yjs-Updates (Deltas)** selbst werden als Historie persistiert — jedes Update mit **Autor** + **Zeit** +
Origin. Daraus lässt sich:

- der Dokumentstand zu **jedem Zeitpunkt** rekonstruieren (Replay bis T),
- eine **change-by-change-, pro-Autor-, zeitlich geordnete** Historie zeigen (echtes Blame),
- auf **wiederherstellbare Punkte** zurücksetzen (benannte Checkpoints + beliebige Zeitpunkte).

Vorteile gegenüber heute: **storage-effizient** (Deltas statt Voll-Snapshots), **permanent/retention-gesteuert**
statt hart gepruned, **korrekte Pro-Autor-Attribution** auch bei Gleichzeitigkeit (jedes Update trägt seinen
Origin/Autor).

## 3. Funktionale Anforderungen

- **R1 — Änderungs-Log:** Jede persistierte Änderung wird als Yjs-Update (Delta) gespeichert, getaggt mit
  `authorUserId` + `timestamp` (+ ggf. Origin/Quelle: Editor, MCP, REST).
- **R2 — Zeitreise/Rekonstruktion:** Dokumentstand zu beliebigem Zeitpunkt/Update rekonstruierbar (Replay).
- **R3 — Blame-/Timeline-Ansicht:** „wer hat wann was geändert" — pro Autor, zeitlich geordnet; „was" als Diff
  zwischen benachbarten Ständen (gerendert aus dem Inhalt). Granularität: siehe offene Fragen.
- **R4 — Wiederherstellbare Punkte:** Restore auf (a) einen beliebigen Zeitpunkt und/oder (b) **benannte
  Checkpoints** (explizite Meilensteine). Restore-Semantik in einer aktiven Collab-Session ist zu definieren
  (CRDT-Merge vs. Hard-Reset; siehe offene Fragen).
- **R5 — Attribution bei Gleichzeitigkeit:** Korrekte Pro-Update-Autorschaft, auch wenn mehrere gleichzeitig
  editieren.
- **R6 — Koexistenz/Migration:** Bestehende `documentRevisions` gehen nicht verloren (z. B. als initiale
  benannte Checkpoints übernehmen) — bzw. ein klarer Migrationspfad.
- **R7 — Zugriffskontrolle:** Historie ansehen / wiederherstellen unterliegt der Doc-Berechtigung (read für
  Ansicht, write für Restore) — über die bestehenden Access-Control-Services.

## 4. Nicht-funktionale Anforderungen

- **N1 — Storage-Effizienz:** Delta-Log + **periodische Kompaktierung/Snapshots** (für schnelles Replay statt
  Replay-from-zero). Update-GC, damit der Log nicht unbegrenzt wächst.
- **N2 — Performance:** Historien-Ansicht und Restore müssen schnell sein (Snapshot + Replay-Fenster, nicht
  vollständiger Replay).
- **N3 — DSGVO/PII (hart):** Die Historie ist **Inhalt + Autor-PII**. Lösch-/Export-Pfade müssen sie einbeziehen
  (Account-Löschung anonymisiert/entfernt Autorschaft; `createdById`-Äquivalent `onDelete: set null`).
  **Retention-Policy** definieren (permanent vs. zeit-/größenbegrenzt) — Datenschutz vs. Nachvollziehbarkeit.
- **N4 — Mandantentrennung:** Historie strikt team-scoped, kein Cross-Team-Leak.
- **N5 — Skalierung:** kompatibel mit dem Single-Body-Authority-Modell; bei späterem Multi-Replica-Betrieb
  (Doc-Sharding / Redis-Extension) konsistent.

## 5. Offene Fragen (vor dem Design zu klären)

1. **Undo-Liste vs. Historie:** Verhältnis zwischen client-seitigem Undo (Yjs `UndoManager`) und server-seitiger
   Historie — dieselbe Oberfläche oder getrennt? (Von Sebastian explizit offen gelassen.)
2. **Unterteilung der Revisionen:** kontinuierlicher Pro-Change-Log **vs.** gruppierte „Sessions"/Checkpoints
   **vs. beides** (feiner Log + benannte Meilensteine)? (Offen gelassen.)
3. **Timeline-Granularität:** pro Update? pro Autor-Burst? pro Session? (Balance Lesbarkeit ↔ Detail.)
4. **Retention:** permanent oder zeit-/größenbegrenzt? Compliance-Anforderungen?
5. **Restore in aktiver Session:** Merge in den laufenden CRDT-Stand vs. Hard-Reset (und wie für gleichzeitige
   Editoren kommuniziert)?
6. **UI/UX:** Darstellung (Blame-View, Timeline, Diff-Ansicht, Checkpoint-Verwaltung).
7. **Migration:** Umgang mit den 50 gedeckelten Bestands-`documentRevisions`.

## 6. Constraints / Abhängigkeiten

- **Reihenfolge:** **nach** dem Body-Projection-Block (Stufe 2/3). Dieser etabliert den CRDT als alleinigen
  Body-Eigentümer + `documents.content` als reine Projektion — die Grundlage, auf der die Update-Historie aufsetzt.
- **Yjs-Fähigkeiten:** Yjs unterstützt Update-Logs + Snapshots (`encodeStateAsUpdate`, `Y.snapshot`,
  Update-Origins). Exakte APIs + Eignung im Design verifizieren. Heutiges `yjsDocuments.state` ist ein **einzelner
  gesquashter** State (kein Update-Log) — dieses Feature ergänzt einen Historien-Store.
- **Nicht** mit dem laufenden Refactor mischen — eigener Workstream, eigenes Design-/Threat-Doc, Sign-off.

## 6a. Eingegliedert: Editor-Body → Yjs-only (vormals Stufe 3.2/3.3)

Der Body-Projection-Block wurde bewusst **bei S2.1 abgeschlossen**; die ursprünglich geplanten Stufen 3.2
(Editor-Body nur über Yjs, HTTP-Body-Save entfernen) und 3.3 (Cleanup) werden **in diesen C-Workstream
gefaltet** und hier mitgelöst — nicht isoliert vorgezogen. Begründung (mehrperspektivisch geprüft, 2026-06-28):

- **Robustheit:** Der heutige Editor hat **zwei** unabhängige Persistenz-Pfade (Yjs/WS **und** debounced
  HTTP-Save inkl. `sendBeacon` on pagehide). Das ist ein **Daten-Sicherheitsnetz**, nicht nur Redundanz —
  fällt ein Pfad aus, rettet der andere. S3.2 würde es auf einen Pfad reduzieren und bräuchte erst einen
  **neuen, zuverlässigen Unload-Flush** (WS kann nicht `sendBeacon`; nötig wäre ein Beacon→Port-Flush, ein
  eigenes security-sensibles Stück).
- **Nutzen:** S3.2 hat **null** nutzersichtbaren Wert (reine interne Reinheit). Die user-relevanten Siege sind
  mit S2.1 + B1 + auth-unify bereits erreicht.
- **Langfristig/Reihenfolge:** C **baut den Save-/Persistenz-Pfad ohnehin neu** (Update-Log, Restore) und
  braucht denselben Unload-Flush. S3.2 jetzt isoliert = den Editor-Kernpfad **zweimal** anfassen. C löst es
  **holistisch** in einem kohärenten Design.
- **Security:** kein vorgezogener neuer Beacon/Body-Write-Surface.

**Bewusst akzeptiertes Restrisiko bis C** (dokumentiert): Der Editor-HTTP-Save schreibt `documents.content` aus
der **Client-Sicht**, der Mirror aus dem **CRDT** → bei _gleichzeitigem_ Editieren eine **transiente
Divergenz** in `documents.content`, die der Mirror binnen Sekunden reconciliert. Konsumenten von
`documents.content` (Export/Suche/GC/Backlinks) sind lag-tolerant; der `yjsDocuments.state` (CRDT) bleibt die
Wahrheit (`loadCollabInitialState` bevorzugt ihn). Harmlos + selbstkorrigierend; wird mit C endgültig beseitigt.

**Zusatz-Anforderung an C aus diesem Punkt:**

- **R8 — Editor-Body Yjs-only + zuverlässiger Unload-Flush:** Der Editor-HTTP-Body-Save entfällt; ein
  zuverlässiges pagehide-Flush (Beacon→Port bzw. lokale Persistenz wie y-indexeddb) ersetzt das heutige
  Sicherheitsnetz **ohne** Datenverlust-Fenster. `documents.content` wird damit reine Projektion mit **einem**
  Schreiber. Threat: T1 (Datenverlust tippender Nutzer) ist hier scharf zu lösen, nicht nur zu mitigieren.

## 7. Abgrenzung (Out of Scope hier)

- Konkrete Schema-/API-/UI-Designs (kommen im Design-Doc).
- Implementierung. Dieses Dokument hält nur die Anforderungen + Entscheidung (C) + offene Fragen fest.
