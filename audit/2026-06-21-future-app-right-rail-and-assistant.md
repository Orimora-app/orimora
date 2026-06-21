# Zukunftsidee: App-weite Right-Rail (Kontext-/Assistenz-Leiste) + RAG

- **Datum:** 2026-06-21
- **Status:** **Idee / Vision** — bewusst NICHT jetzt gebaut. Festgehalten, damit die
  Überlegung nicht verloren geht (Auslöser: Diskussion, ob der Panel-Toggle in die Top-Navi
  gehört).
- **Kurzfassung:** Heute ist das rechte Panel rein dokument-bezogen und lebt im Doc-Layout.
  Die Vision ist eine **app-weite rechte Leiste**, deren Inhalt **routen-/kontextabhängig** ist
  — und langfristig ein **RAG-gestützter Assistenz-/Kontext-Bereich** über die gesamte
  Wissensbasis.

---

## 1. Warum heute NICHT in die Top-Navi (Entscheidung 2026-06-21)

- Alle fünf aktuellen Panel-Tabs (Inhalt, Verlauf, Rückverweise, Kommentare, KI) sind **100 %
  dokument-spezifisch**. Es gibt keinen Nicht-Dokument-Use.
- Das Panel wird strukturell im **Doc-Grid** (`doc/[id]/+layout`-Ebene, `.doc-shell`) gerendert.
  In P2 haben wir es **bewusst** dort verortet und _nicht_ in der globalen App-Shell — Begründung
  (siehe `2026-06-20-doc-panels-unify-grid-refactor.md`, E2): eine globale rechte Spalte würde
  **alle `(app)`-Seiten** berühren = Regressionsrisiko.
- Ein Top-Navi-Button heute wäre also ein Icon, das nur auf Doc-Routen erscheint, ein nur dort
  existierendes Panel mit nur doc-spezifischem Inhalt toggelt — funktional ein Dokument-
  Kontroll-Element in app-globaler Chrome. Das vermischt die Ebenen ohne app-globale Funktion.
- **Konsequenz:** Toggle bleibt vorerst Dokument-Chrome (ein `meta-btn--panels`-Toggle in der
  Meta-Bar, der das Panel ein-/ausblendet; Tab-Wahl im Panel selbst). Top-Navi erst, wenn das
  Panel wirklich app-weit etwas kann (siehe unten).

---

## 2. Die Vision: app-weite, kontextabhängige Right-Rail

Eine persistente rechte Leiste auf App-Shell-Ebene (wie die linke Sidebar), deren **Content-
Provider von der aktuellen Route abhängt**. Beispiele:

| Kontext / Route           | Möglicher Right-Rail-Inhalt                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Startscreen / Home**    | Recent documents, „veraltete Dokumente" (lange nicht aktualisiert), Gamification-Charts, Library-Stats (Anzahl Docs/Tags/Collections, Aktivität) |
| **Dokument** (`doc/[id]`) | Heutige Tabs: Inhalt/Verlauf/Rückverweise/Kommentare/KI                                                                                          |
| **Suche**                 | Facetten, gespeicherte Suchen, „ähnliche Dokumente" (Embedding-Nähe)                                                                             |
| **Collection/Tag**        | Collection-Stats, enthaltene Docs, verwaiste/Tag-Vorschläge                                                                                      |
| **Settings/Gamification** | (bewusst leer oder ausgeblendet — kein erzwungener Inhalt)                                                                                       |

**Prinzip:** Die Leiste ist _eine_ persistente UI-Fläche mit _austauschbarem_ Inhalt — der
Nutzer lernt einen Ort, der Kontext füllt ihn. Persistenz (offen/Breite) bereits in P4 angelegt
(`user.preferences.docPanelTab` + localStorage-Breite) — generalisierbar auf einen app-weiten
`rightRailOpen`/`rightRailTab`.

---

## 3. RAG-Architektur-Idee (der eigentlich spannende Teil)

Die Right-Rail ist der natürliche Ort für einen **persistenten, retrieval-gestützten
Assistenten/Kontext** — nicht nur „KI-Chat im Dokument", sondern eine Fläche, die _proaktiv_
relevantes Wissen aus der eigenen Knowledge-Base einblendet.

### 3.1 Retrieval-Schicht (Vorarbeit, unabhängig von der UI)

- **Embeddings pro Dokument(-Chunk):** Inhalte chunken (Heading-/Block-basiert, passt zu unserer
  ProseMirror-Struktur), pro Chunk ein Embedding. Speicherung: `pgvector` in PostgreSQL (wir sind
  schon auf PG 16+ via Drizzle — `vector`-Spalte + HNSW-Index), kein separater Vektor-Store nötig.
- **Mandanten-/ACL-sauberes Retrieval:** Jede Similarity-Query filtert über `teamId` **und** das
  Dokument-Read-Access-Predicate (`buildDocumentReadAccessPredicate`) — Retrieval darf **nie**
  Dokumente einblenden, die der User nicht lesen darf (IDOR-Klasse, siehe `policies/CLAUDE.md`).
  Das ist der kritische Security-Punkt: RAG-Kontext = Lesezugriff, also dieselbe Policy.
- **Inkrementelle Indexierung:** über die bestehende BullMQ-Queue beim Dokument-Save/Update
  (Event `documents.update` → Re-Embed der geänderten Chunks). Kein Voll-Reindex.
- **Outbound-Sicherheit:** Embedding-/LLM-Calls laufen über den bestehenden SSRF-sicheren,
  verschlüsselten Provider-Pfad (`server/ai/*`, `safeOutboundFetch`); Keys at-rest verschlüsselt.

### 3.2 Assistenz-Funktionen auf der Right-Rail (UI-Schicht)

Aufsteigend nach Ambition:

1. **„Ähnliche Dokumente"** (passiv): Beim Öffnen eines Docs zeigt die Rail per Embedding-Nähe
   verwandte Dokumente — pure Retrieval, kein LLM, billig + sofort nützlich.
2. **Kontext-Antworten mit Quellen** (RAG-Chat): Der heutige KI-Tab wird retrieval-augmentiert —
   Frage → Top-k Chunks (ACL-gefiltert) → Antwort **mit Zitaten/Backlinks** auf die Quell-Docs.
   Hebt den KI-Tab von „schreibt Text" zu „beantwortet aus _meinem_ Wissen".
3. **Proaktive Vorschläge:** „Diese 3 Docs widersprechen sich", „dieser Abschnitt existiert
   schon in Doc X" (Dedupe), „veraltet — zuletzt vor 8 Monaten aktualisiert, 4 neuere Docs
   referenzieren es".
4. **Cross-Doc-Aktionen:** „fasse diese Collection zusammen", „erzeuge eine MOC/Index-Seite aus
   diesen Tags" — Assistent schreibt zurück über die bestehenden Editor-Insert-Pfade
   (`ai-insert.ts`), aber mit Multi-Doc-Retrieval als Kontext.

### 3.3 Warum die Right-Rail dafür der richtige Ort ist

- Persistent + kontextabhängig = der Assistent „weiß", wo der User ist (welches Doc/Collection/
  Suche) und kann Retrieval automatisch auf diesen Kontext seeden.
- Eine Fläche für „Kontext aus meinem Wissen" (Retrieval-Listen) **und** „Dialog darüber" (Chat)
  — statt zwei getrennter Systeme.

---

## 4. Architektur-Pfad (wenn es geschnitten wird)

1. **Panel aus dem Doc-Layout in die App-Shell heben:** rechte Grid-Spalte in `(app)/+layout`
   (analog linker Sidebar), Doc-Layout rendert dann nur noch _Inhalt_ in die Rail statt der
   eigenen Spalte. Achtung: das ist genau die in P2 vermiedene „berührt alle (app)-Seiten"-
   Änderung — also sauberes Vorgehen mit E2E-Netz, schrittweise.
2. **Content-Provider-Muster:** Right-Rail rendert je Route ein Snippet/Component (Registry oder
   einfache `{#if route}`-Verzweigung). Doc-Provider = die heutigen 5 Tabs (bereits sauber
   getrennt: `DocSidePanel` + Tab-Inhalte).
3. **State generalisieren:** `DocPanel` → `RightRail`-Singleton (das in Abschnitt 1 erwähnte
   `zen`/`theme`-Muster); Persistenz von `docPanelTab` auf einen generischen `rightRailTab`
   erweitern. Der in P4 gelegte Hydrate/Persist-Mechanismus trägt das schon.
4. **Top-Navi-Toggle:** _jetzt_ korrekt — die Rail kann app-weit etwas, also gehört der Toggle
   in stabile globale Chrome (bestehendes Panel-Icon). Der Schritt ist dann billig (Singleton +
   `{#if rail-has-content-for-route}`).
5. **RAG separat & zuerst:** Die Retrieval-Schicht (3.1) ist unabhängig von der UI und sollte
   als eigenes Feature mit Threat-Model (ACL-gefiltertes Retrieval!) vorgezogen werden, bevor
   die Assistenz-UI darauf aufsetzt.

---

## 5. Nicht vergessen / Leitplanken

- **ACL ist nicht verhandelbar:** Retrieval = Lesezugriff. Jede Embedding-Query filtert über
  Team + Read-Policy. Ein RAG-Leak wäre Broken Access Control der schlimmsten Sorte.
- **Datenschutz:** Embeddings sind abgeleitete PII-haltige Daten — Lösch-/Export-Pfade
  (`account-deletion.ts`) mitziehen; keine Doc-Inhalte in Job-Payloads/Logs.
- **Inkrementell ausliefern:** „Ähnliche Dokumente" (3.2.1) ist der billigste erste Schritt mit
  sofortigem Nutzen und ohne LLM-Kosten — guter Einstieg, um pgvector + ACL-Retrieval zu härten,
  bevor teure Assistenz-Funktionen folgen.
- **YAGNI für die Shell-Rail:** Erst bauen, wenn ein _zweiter_ echter Right-Rail-Inhalt (z. B.
  Startscreen-Insights) konkret geplant ist — sonst bleibt es Doc-Chrome.
