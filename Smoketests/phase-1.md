# Smoke-Test — Phase 1: Restricted-Collection-ACL (Audit Round 3, Cluster 1)

**Datum angelegt:** 2026-06-10
**Deckt ab:** die 6 Cluster-1-Commits (`5d16cce`…`8028c5f`) — Suche+GIN-Index, Doc-Loader-Aggregate, Content-Routen, MCP-Read-Surface, Notification-Fan-out, Misc-Reads.
**Findings:** A3-H-8…15, H-19, M-15/16/17/18/19/20.
**Ziel:** Zwei Fragen beantworten — _„Sieht das ausgeschlossene Mitglied das Geheime nirgends?"_ und _„Sieht es das Normale überall?"_. Stimmen beide, ist Cluster 1 live bestätigt.

---

## Setup (einmalig, als Admin/Owner)

1. **Zweites Konto** als normales Mitglied bereithalten (einladen oder vorhandenes) — am besten in einem zweiten Browser/Inkognito parallel offen.
2. **Collection anlegen**, darin **ein Dokument mit eindeutigem Titel** (z. B. `ZZZGEHEIM Quartalszahlen`) und etwas Fließtext.
3. An der Collection → **Zugriff** → **„Restrict this collection"** aktivieren und **nur dich** listen — das Mitglied **nicht**.

> UI-Hinweis: Das Zugriffs-Modal ist `CollectionAccessModal`; restringierte Collections tragen ein Schloss-Icon.

---

## A. Kritischer Negativ-Test (als das **ausgeschlossene Mitglied**)

Der Kern — vor dem Fix war hier überall der Titel/Snippet sichtbar.

| #   | Schritt                                                                                                             | Erwartet                                                                  | OK? |
| --- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --- |
| A1  | **Suche** nach `ZZZGEHEIM`                                                                                          | **nichts** (wichtigster Test — vorher leakten Titel **und** Body-Snippet) | ☐   |
| A2  | **@-Mention**: in einem anderen Doc `@ZZZGEHEIM` tippen                                                             | **kein** Vorschlag                                                        | ☐   |
| A3  | **Direkt-URL** `/doc/<id>` des Geheim-Docs aufrufen                                                                 | **404**                                                                   | ☐   |
| A4  | **„Zuletzt angesehen"** (Home): Doc **einmal ansehen, solange die Collection noch offen ist**, dann erst restricten | Doc **verschwindet** aus der Recently-Liste                               | ☐   |
| A5  | _(optional, falls Backlinks/Verschachtelung genutzt)_ offenes Doc, das auf das Geheim-Doc verlinkt                  | **Backlinks-Panel** und **Breadcrumb** zeigen den Geheim-Titel **nicht**  | ☐   |
| A6  | **In-App-Glocke**: Admin ändert/veröffentlicht das Geheim-Doc                                                       | Benachrichtigung taucht beim Mitglied **nicht** in der Glocke auf         | ☐   |

---

## B. Nicht-Regression — der **wichtigere** Check (als **Admin** _und_ als **Mitglied**)

Der Fix zieht den Zugriffsfilter in _jeden_ Lesepfad. Das Hauptrisiko ist nicht ein Leak, sondern dass versehentlich **un**restringierte Docs versteckt werden.

| #   | Rolle    | Schritt                                                                               | Erwartet                       | OK? |
| --- | -------- | ------------------------------------------------------------------------------------- | ------------------------------ | --- |
| B1  | Admin    | `ZZZGEHEIM` suchen                                                                    | **wird gefunden, mit Snippet** | ☐   |
| B2  | Admin    | Export / Revisions / „zu Template" am Geheim-Doc                                      | funktionieren normal           | ☐   |
| B3  | Mitglied | ein **normales (offenes)** Dokument in **Suche, Home-Feed, @-Mention, Direkt-Aufruf** | **überall normal sichtbar**    | ☐   |
| B4  | Mitglied | offenes Doc fehlt plötzlich irgendwo                                                  | **→ Bug, sofort melden**       | ☐   |
| B5  | Mitglied | **Reaktion** auf einen Kommentar in einem **offenen** Doc                             | funktioniert                   | ☐   |
| B6  | Mitglied | **Reaktion** auf einen Kommentar im **Geheim-Doc**                                    | **abgelehnt**                  | ☐   |

---

## C. Nicht sinnvoll per UI testbar

- **MCP-Read-Tools** (A3-H-14): braucht API-Key + MCP-Client. Die Logik ist durch den neuen Test (`brain-tools.test.ts`) abgedeckt, aber nicht klick-testbar.
- **Web-Push-Payload**: braucht VAPID-Setup. Der In-App-Glocken-Feed (A6) deckt denselben Empfänger-Filter ab.

---

## Performance

Ehrlich: Den Such-Speedup (~6,9 s → ~263 ms, gemessen) merkt man **erst bei vielen Dokumenten** (Tausende). Bei kleiner Testdatenmenge war die Suche ohnehin schnell — **kein** spürbarer Unterschied ist hier **kein** Mangel.

---

## Ergebnis

- [ ] **A (Geheimes bleibt geheim)** bestanden
- [ ] **B (Normales bleibt sichtbar)** bestanden

→ Beide grün = **Cluster 1 live bestätigt.**
