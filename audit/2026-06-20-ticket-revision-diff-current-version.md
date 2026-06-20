# Ticket: Revisions-Diff kennt die „aktuelle Version" nicht

- **Datum:** 2026-06-20
- **Typ:** Bug / Feature-Lücke (UX)
- **Status:** Offen — bewusst zurückgestellt hinter den Panel-Refactor
  (`audit/2026-06-20-doc-panels-unify-grid-refactor.md`).
- **Severity:** MEDIUM (Datenintegrität unberührt; reines Anzeige-/Vergleichs-Defizit).
- **Vorbestehend:** Ja. Unabhängig vom Panel-Refactor (P1.3 hat nur den client-seitigen
  Diff-State entkoppelt; Throttle, Head-Bestimmung, Endpoint, Listen-Laden sind unverändert).

## Symptom

Nach Änderungen am Dokument zeigt der Revisions-Diff **nicht** den aktuellen Stand. Der Vergleich
läuft gegen den letzten gespeicherten Snapshot, der Minuten alt sein kann — die gerade getippte
Version ist im Verlauf nicht als vergleichbare Version sichtbar.

## Ursache (am Code verifiziert)

Das Revisions-System kennt **nur gespeicherte Snapshots**, keine Live-Version:

1. **Throttle:** Beim Content-Save wird höchstens alle **5 Min** (`REVISION_THROTTLE_MS`) ein
   Snapshot erstellt (`src/lib/server/services/documents.ts:771–792`). Live-Edits landen sofort in
   `documents.content`, erzeugen aber keinen sofortigen Snapshot.
2. **Head = neuester Snapshot, nicht Live:** `headRevisionId = revisions[0].id`
   (`src/lib/components/editor/RevisionList.svelte:44–45`). Der Diff vergleicht
   `selectedRevision ↔ neuester Snapshot`, nie gegen `documents.content`.
3. **Endpoint kann es nicht:** `revisionDiff` verlangt `fromId` **und** `toId` als Revision-UUID
   (`src/routes/api/documents.revisionDiff/+server.ts:9–10`); `documents.revisions` liefert nur
   DB-Snapshots. Es gibt kein „current"-Konzept. Zusätzlich lädt die Liste nur beim Panel-Öffnen
   (`RevisionList.svelte:174`), nicht nach Edits.

## Lösung (Option A — empfohlen)

„Aktuelle Version" als erstklassiges Diff-Ziel:

1. `documents.revisions` liefert zusätzlich einen synthetischen Top-Eintrag „Aktuelle Version" (aus
   `documents.content` / `revision` / `updatedAt`) — markiert, nicht löschbar/wiederherstellbar.
2. `revisionDiff` akzeptiert `toId: 'current'` (Schema lockern: uuid **oder** `'current'`) und difft
   dann gegen `documents.content` statt gegen eine Snapshot-Zeile.
3. `head` wird die aktuelle Version → der Diff zeigt immer den echten Stand.

**Synergie:** Derselbe Mechanismus (diff gegen beliebigen Inhalt statt nur Revision-UUID) ist die
Basis für die separat angedachte **„zwei Dokumente vergleichen"**-Funktion und passt zur
source-agnostischen `src/lib/components/editor/revision-diff.ts` aus P1.3. Nach dem Panel-Refactor
ist der Diff-Code vollständig entkoppelt → Umsetzung dann günstiger.

Verworfen: (B) Snapshot beim History-Öffnen erzwingen (Snapshot-Flut; löst Live-Stand nach weiteren
Edits nicht). (C) Liste nach Save neu laden (behebt das Kernproblem nicht).

## Aufwand

~0,5–1 Tag: Endpoint (`toId: 'current'` + content-Quelle), synthetischer Listen-Eintrag,
Schema-Lockerung, Tests (pure Diff-Logik ist bereits getestet). **Nach** P1–P4 umsetzen.
