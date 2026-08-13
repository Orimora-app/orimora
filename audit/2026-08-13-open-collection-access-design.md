# Design-Doc: Zugriff auf offene Sammlungen (Collab-Auth-Divergenz)

**Datum:** 2026-08-13 · **Status:** Umgesetzt 2026-08-13 (Commits 7f07024, 826a912, beb3cc3, 5a4860b) · **Severity:** HIGH
**Auslöser:** Beta-Tester-Feedback — Mitglieder sehen den Dokumenttext kurz und dann nicht mehr;
Log zeigt im Sekundentakt `Collab auth failed: read also denied, NO_PERMISSION`.

Finding-IDs dieses Dokuments: **OC-1** (Autorisierungs-Divergenz), **OC-2** (readOnly erreicht
die UI nicht), **OC-3** (kein Sync-Guard → Inhalt verschwindet), **OC-4** (Reconnect-Sturm),
**OC-5** (Fail-open bei hängender/team-fremder Collection-Referenz, Strukturanalyse
2026-08-13), **OC-6** (createDocument prüft die Ziel-Collection nicht — angrenzend, eigenes
Arbeitspaket).

---

## 1. Befunde (Ist-Zustand, am Code verifiziert)

**OC-1 — Zwei Antworten auf „darf der lesen?"** Beide Pfade lösen die ACL über dieselbe
Funktion auf (`getEffectiveDocumentPermission`). Der einzige Unterschied ist ein Kurzschluss:

| Pfad          | Ort                                                                  | Verhalten bei offener Sammlung ohne ACL-Eintrag              |
| ------------- | -------------------------------------------------------------------- | ------------------------------------------------------------ |
| Seite         | `routes/(app)/doc/[id]/+page.server.ts:45` → `canReadDocument`       | `if (!col \|\| !col.isRestricted) return true` → **erlaubt** |
| Collab-Socket | `collaboration/hocuspocus.ts:377` → `assertResourceAccess(…,'read')` | `permission === null` → **NO_PERMISSION**                    |

`assertResourceAccess` kennt den Begriff „offene Sammlung" nicht. Es prüft System-Admin →
Owner → expliziten ACL-Eintrag (`access-control.ts:192-232`). Die Berechtigungskette ist
Dokument-ACL → Collection-ACL → `null` (`services/permissions.ts:270`). Eine offene Sammlung
hat per Definition keinen Eintrag — das ist der Sinn des Modus —, also liefert sie `null`.

Der Kommentar an der Fail-closed-Stelle zeigt, dass die Divergenz bewusst entstand, ohne die
Folge für den Collab-Pfad zu bedenken (`access-control.ts:222`):

> `null` permission means "no explicit grant" — handled as NO_PERMISSION (fail-closed). The old
> behaviour silently allowed reads — that drift is closed here.

**Reichweite ist größer als Collab.** Auch `updateDocument` (Titel, Emoji, `fullWidth`) läuft
über `assertResourceAccess(…, 'write')`. Ein Mitglied kann in einer offenen Sammlung heute
faktisch **nichts** ändern. Collab macht es nur sichtbar, weil dort der Text verschwindet.

**OC-2 — Der Server-`readOnly` erreicht die UI nie.** `hocuspocus.ts:403` setzt
`data.connectionConfig.readOnly`, aber weder `collaboration-provider.ts` noch `Editor.svelte`
lesen ihn aus (verifiziert: keine Fundstelle). Ein Nutzer mit Nur-Lese-Recht bekommt einen
scheinbar normalen Editor, tippt, und der Server verwirft die Updates stillschweigend. Aus
Nutzersicht nicht von Datenverlust unterscheidbar.

**OC-3 — Kein Sync-Guard.** Nichts hindert einen leeren `ydoc` daran, den servergerenderten
Inhalt zu ersetzen. Das erzeugt das „Text blitzt auf und ist weg". **Dieser Mechanismus greift
auch nach dem Fix von OC-1** — bei Deploy, Netzwerkabbruch, Server-Neustart.

**OC-4 — Reconnect-Sturm.** Bei endgültiger Ablehnung versucht der Provider im Sekundentakt
erneut. `ConnectionStatus.svelte:5` kennt nur `connected|connecting|disconnected` — für
„kein Zugriff" existiert kein Zustand.

**Kein Datenverlust in der DB.** `store()` (`hocuspocus.ts:449`) läuft nur für authentifizierte
Verbindungen. Der abgelehnte Client kommt nie so weit; der leere Zustand kann nicht persistiert
werden. Der Schaden ist visuell + Last, nicht Datenintegrität.

### Ergänzende Strukturbefunde (2026-08-13, zweiter Durchgang)

**Dokumente ohne Sammlung existieren by design.** Rückfrage aus dem Review: „sollte nicht
möglich sein". Verifiziert: doch, über vier Wege —

1. `CreateDocumentSchema.collectionId: z.string().uuid().optional().nullable()`
   (`schemas/documents.ts:81`) — die interne API erlaubt das Weglassen explizit.
2. MCP `create_document`: `collectionId: collectionId ?? null` (`mcp/server.ts:717`).
3. Service-Vertrag `CreateDocumentInput.collectionId?: string | null`; der Resolver macht
   daraus `null` (`documents.ts:100` `effectiveCollectionId`).
4. Schema-Ebene: kein `.notNull()`, FK `onDelete: 'set null'` (`schema/documents.ts:25-27`)
   — ein Hard-Delete der Collection erzeugt strukturell solche Zeilen. (Einen In-App-
   Hard-Delete-Pfad gibt es derzeit nicht; `deleteCollection` ist Soft-Delete.
   Nebenbefund: dessen Doc-Kommentar „Documents … lose their collectionId" ist falsch/veraltet
   — beim Soft-Delete behalten Dokumente ihre `collectionId`.)

`quick_capture` ist **kein** solcher Pfad (verlangt eine konfigurierte Inbox-Collection).
Beide Lesepfade behandeln `collectionId IS NULL` heute übereinstimmend als team-lesbar
(`canReadDocument:491` und der `IS NULL`-Zweig im Listen-Prädikat) — die Semantik ist also
etabliert und konsistent, nur die Schreibseite (`assertResourceAccess`) verweigert auch hier.

**OC-5 — Fail-open bei hängender/team-fremder Collection-Referenz.**
`canReadDocument:499`: `if (!col || !col.isRestricted) return true` — wenn die Collection
unter dem Team des Actors **nicht gefunden** wird (`!col`), ist das Ergebnis „lesbar".
Erreichbar, weil `createDocument` eine direkt übergebene `collectionId` **nicht** gegen
`teamId` validiert (nur der Template-Default-Zweig wird validiert, `documents.ts:60-72`);
Zod prüft nur das UUID-Format, und der FK ist nicht team-scoped. Ein Dokument kann also auf
eine team-fremde Collection zeigen: per Direktlink team-lesbar (fail-open), in Listen
unsichtbar (das Prädikat ist dort fail-closed) — eine weitere stille Divergenz derselben Art
wie OC-1. Konsequenz für Ebene 1: Der neue Resolver-Zweig muss **team-scoped und fail-closed**
sein (fehlende Zeile ⇒ `null`), er darf `!col → true` **nicht** übernehmen. Mit A2 (Entfernen
des Kurzschlusses) verschwindet der Fail-open-Ast als Nebeneffekt.

**OC-6 — `createDocument` prüft die Ziel-Collection gar nicht (angrenzend).** Die Route
`documents.create` prüft nur die Capability `document.create`; weder Route noch Service rufen
`assertResourceAccess('write')` auf der Ziel-Collection auf. Ein Mitglied kann damit heute in
eine **restricted** Collection schreiben (Dokument anlegen), aus der es ausgeschlossen ist —
und das Dokument wird deren Mitgliedern angezeigt. Vorbestehend, wird durch diese Änderung
weder verursacht noch verschlimmert; gehört aber als eigenes Paket (A7) behoben, nicht still
mitgebündelt. (MCP/v1 prüfen ihre AccessMap; die Lücke ist der Cookie-Pfad.)

---

## 2. Intendierte Semantik (aus den UI-Texten abgeleitet)

`messages/en.json` definiert den Vertrag gegenüber dem Nutzer:

```
collection_access_restricted_hint: "Only listed users and groups can see and edit this collection."
collection_access_open_hint:       "Everyone in the workspace can access this collection."
```

Damit ist **nicht der Lesepfad zu lax, sondern der Schreibpfad zu streng**. Die Implementierung
hält das Versprechen für `restricted` ein und bricht es für `offen`.

---

## 3. Gesperrte Entscheidungen (Sign-off 2026-08-13)

1. **Offene Sammlung ⇒ Team-Default `read_write`.** Mitglieder dürfen lesen und schreiben.
2. **Die Capability bleibt die zweite Ebene.** Ein Viewer ohne `document.create` kann trotz
   offener Sammlung nicht schreiben. Das Zwei-Ebenen-Modell aus `policies/CLAUDE.md` bleibt
   vollständig erhalten — der Team-Default ersetzt nur die _Resource-Permission_, nie die
   Capability-Prüfung.
3. **Design-Doc vor Code**, Sign-off abwarten.
4. **§9 Frage 2 entschieden (2026-08-13): Option (a)** — Dokumente ohne Sammlung erhalten
   denselben Team-Default `read_write` wie offene Sammlungen. Eine Regel, kein Sonderfall.
5. **Reihenfolge:** A6 → A5 → A1–A4 → A7 (eigener `security:`-Commit).

---

## 4. Auswirkungsanalyse (alle 40 Aufrufstellen erhoben)

`assertResourceAccess` wird an **40** Stellen aufgerufen (ohne Tests), verteilt auf:

| Level   | Ressource  | Anzahl | Wirkung des Team-Defaults                                  |
| ------- | ---------- | ------ | ---------------------------------------------------------- |
| `read`  | document   | 6      | **Neu erlaubt** — u. a. der Collab-Fallback (OC-1)         |
| `read`  | collection | 2      | **Neu erlaubt** — `collection-zip` (Export)                |
| `write` | document   | 23     | **Neu erlaubt** — Editieren, Kommentare, Checkpoints, Tags |
| `write` | collection | 9      | **Neu erlaubt** — u. a. `tags.ts:622`                      |
| `admin` | —          | **0**  | —                                                          |

**Zentraler Befund fürs Threat-Model: Es gibt keinen einzigen `admin`-Level-Aufruf.** Die
Änderung kann daher **keine** Rechteverwaltung und keine destruktive Operation freischalten.
Löschen ist separat über `requireDestructiveCapability` abgesichert (11 Aufrufstellen), die von
dieser Änderung unberührt bleibt.

**A3 fällt kleiner aus als zunächst angenommen (Strukturanalyse 2026-08-13):**
`buildDocumentReadAccessPredicate` (`access-control.ts:695`) implementiert die Ziel-Semantik
für **Lesen bereits heute** — es enthält sowohl den `collectionId IS NULL`-Zweig als auch den
`EXISTS (… c.is_restricted = FALSE …)`-Zweig, jeweils team-scoped und fail-closed.
`listDocumentReaderIds` spiegelt laut Kommentar dieselben fünf Bedingungen. Nach A1 stimmen
Einzelfall-Check und Listen-Prädikat also überein, **ohne dass das Prädikat angefasst wird**.
A3 reduziert sich damit auf Verifikation + Äquivalenz-Tests (Liste ↔ Einzelfall) statt
Implementierung. Zu verifizieren bleiben `filterReadableResources` und die Bulk-Resolver
(`permissions.ts:276 ff.`, F-02-011), die eigene Wege gehen.

---

## 5. Lösungsdesign

### Ebene 1 — Eine Wahrheit statt zwei (behebt OC-1)

Das Konzept „offene Sammlung ⇒ Team-Default" gehört in die **gemeinsam genutzte**
Berechtigungsauflösung, nicht als zweite Kopie in `assertResourceAccess`. Zielbild:

```
getEffectiveDocumentPermission(db, userId, teamId, docId)
  1. documentPermissions (user/group)            → falls vorhanden: diese
  2. collectionPermissions (user/group)          → falls vorhanden: diese
  3. NEU: collectionId IS NULL                   → TEAM_DEFAULT_PERMISSION  (§9 Frage 2)
  4. NEU: Collection im Team + nicht restricted  → TEAM_DEFAULT_PERMISSION ('read_write')
  5. sonst                                       → null  (fail-closed, unverändert)
```

Zweig 4 ist **team-scoped und fail-closed** (OC-5): Die `isRestricted`-Abfrage filtert auf
`teamId`; liefert sie keine Zeile (team-fremde oder hängende Referenz), ist das Ergebnis
`null` — ausdrücklich **nicht** die Übernahme von `canReadDocument`s `!col → true`.
Soft-gelöschte Collections werden wie bisher **nicht** herausgefiltert (Kontinuität: eine
soft-gelöschte restricted Collection bleibt restricted, eine offene offen; Restore ändert
die Semantik nicht).

Damit wird der Kurzschluss in `canReadDocument` (`access-control.ts:499`) **redundant** und
entfällt — die Divergenz ist strukturell beseitigt statt an zwei Stellen parallel gepflegt.
Verhaltensänderung durch A2 gegenüber heute, bewusst und testpflichtig: der
Fail-open-Ast für hängende Referenzen (OC-5) wird fail-closed.

**Warum nicht in `assertResourceAccess`:** Das wäre die dritte Implementierung derselben Regel
und würde die Drift nur verschieben. Der Preis der gewählten Variante ist die größere
Reichweite — deshalb Arbeitspaket A3 (Listen-Pfade) als Pflichtteil.

**Dokumente ohne Sammlung** (`collectionId === null`) sind by design möglich (§1,
Strukturbefunde) und heute in beiden Lesepfaden team-lesbar. Zweig 3 übernimmt das; ob der
Team-Default dort `read_write` (eine Regel für alles, empfohlen) oder nur `read`
(Schreiben bleibt Owner-only wie heute) ist, ist §9 Frage 2 — die einzige echte
Semantik-Entscheidung, die dieses Doc noch offenlässt.

### Ebene 2 — Modus sichtbar machen (behebt OC-2)

- `readOnly` vom Socket zum Client durchreichen (`connectionConfig` → Provider → `Editor.svelte`).
- `Editor.svelte` hat mit `editable` (`:41`, `:382 setEditable`) bereits alles Nötige.
- Ein Nur-Leser sieht dann einen erkennbar schreibgeschützten Editor statt eines Editors, der
  Eingaben schluckt. **Das behindert Collaboration nicht — es macht den Zustand ehrlich.**

### Ebene 3 — Inhalt nie verlieren (behebt OC-3/OC-4)

- Editor-Inhalt erst durch den Yjs-Zustand ersetzen, wenn der Provider **synced** meldet.
  Bis dahin bleibt der servergerenderte Inhalt stehen.
- Bei endgültiger Ablehnung (Auth) den Reconnect stoppen statt im Sekundentakt zu wiederholen.
- `ConnectionStatus.svelte` um einen Zustand „kein Zugriff" erweitern (i18n EN+DE).

**Ebene 3 ist unabhängig von OC-1 wertvoll** und der einzige Teil, der auch gegen künftige
Verbindungsprobleme schützt. Sie hat keinen Security-Bezug und könnte vorgezogen werden.

---

## 6. Threat-Model

| Angriff / Risiko                                                | Bewertung                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mitglied liest fremdes Dokument in **restricted** Sammlung      | Unverändert blockiert — Zweig 3 greift nur bei `isRestricted = false`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Mitglied schreibt in offener Sammlung, obwohl es nur lesen soll | Verhindert durch die Capability-Ebene (`document.create`). Viewers behalten Nur-Lese-Zugriff.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Mitglied löscht Dokument/Sammlung                               | Nicht betroffen — Löschen läuft über `requireDestructiveCapability`, 0 `admin`-Aufrufe im geänderten Pfad.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Mitglied ändert Berechtigungen                                  | Nicht betroffen — `*.manage_permissions` verlangt `admin`, wird nicht durch Team-Default erreicht.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Team-fremder Zugriff (IDOR)                                     | Unverändert — Team-Isolation passiert vorher in `loadResourceOwnerInfo` (NOT_FOUND).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| API-Key / Folder-Share-Token erbt Team-Default                  | **Weitgehend entwarnt (Vorabprüfung 2026-08-13).** `serviceActorForApiKey` erzeugt einen Aktor mit den Capabilities des Key-_Besitzers_; der `restrictedMode` hängt allein an der AccessMap. Erhoben: **alle fünf** Aufrufer von `serviceActorForApiKey` prüfen zusätzlich die AccessMap (`api-helpers.ts`, `mcp/server.ts`, `attachments.upload`, `internal/body-command`, `v1/documents/[id]`). Ein restricted-Key kann daher nicht über seine AccessMap hinaus gelangen. **Auflage:** `api-helpers.ts` (2× `assertResourceAccess`, 1× AccessMap-Check) im Detail verifizieren — die Zählung ist ein Indikator, kein Beweis. |
| Öffentlich geteiltes Dokument / anonymer Leser                  | **Entwarnt (Vorabprüfung 2026-08-13).** `shares.ts:80` nutzt `canReadDocument` nur beim _Erstellen_ eines Shares, mit dem Kontext des erstellenden Mitglieds (H-4: „actor must be able to READ before exposing"). Für offene Sammlungen liefert `canReadDocument` schon heute `true` — das Verhalten bleibt identisch. Der anonyme Auflösungspfad ist laut Kommentar bewusst „out-of-scope for ADR 0003's `assertResourceAccess`" und damit unberührt.                                                                                                                                                                         |

Beide A4-Punkte wurden vorab geprüft und sind entwarnt; es bleibt die Detailverifikation von
`api-helpers.ts`. Zusätzlich risikomindernd: **`getEffectiveDocumentPermission` wird
ausschließlich aus `access-control.ts` aufgerufen** — die Änderung aus Ebene 1 ist damit eng
gekapselt und kann nicht an unbekannten Stellen durchschlagen.

---

## 7. Arbeitspakete

| ID     | Paket                                                                                                                                                                                                 | Abhängigkeit |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| **A1** | Team-Default in `getEffectiveDocumentPermission`/`…CollectionPermission`; Konstante `TEAM_DEFAULT_PERMISSION`; `collectionId === null` beibehalten                                                    | —            |
| **A2** | Kurzschluss in `canReadDocument` entfernen. Verhalten identisch **außer** OC-5: hängende/team-fremde Referenz wird fail-closed (bewusste Änderung, eigener Test)                                      | A1           |
| **A3** | Reduziert auf Verifikation (§4): Prädikat implementiert die Ziel-Semantik bereits — Äquivalenz-Tests Liste ↔ Einzelfall; `filterReadableResources` + Bulk-Resolver prüfen                             | A1           |
| **A4** | Reduziert: nur noch `api-helpers.ts` im Detail verifizieren + Regressionstest „restricted-Key sieht nicht mehr als vorher" (Threat-Model §6 ist vorab entwarnt)                                       | A1           |
| **A5** | `readOnly` durchreichen (OC-2), `Editor.svelte` auf `editable` setzen                                                                                                                                 | —            |
| **A6** | Sync-Guard + Reconnect-Stopp + `ConnectionStatus`-Zustand (OC-3/OC-4), i18n EN+DE                                                                                                                     | —            |
| **A7** | **OC-6** (vorbestehend, angrenzend): `assertResourceAccess('write')` auf die Ziel-Collection in `createDocument` — auch für den Verschieben-Pfad (`collectionId`-Änderung in `updateDocument`) prüfen | —            |

A5/A6 sind unabhängig von A1–A4 und können vorgezogen werden. A7 ist ein eigenständiger
vorbestehender Befund — er wird hier festgehalten, aber nicht still mitgebündelt.

---

## 8. Testplan

Pflicht (Unit/Integration, `$lib/server` ≥80 % Coverage-Regel):

1. Offene Sammlung, Mitglied ohne ACL-Eintrag → `assertResourceAccess('read')` **und**
   `('write')` erfolgreich; `canReadDocument` liefert identisch `true`.
2. Offene Sammlung, Viewer **ohne** `document.create` → `read` ok, `write` scheitert mit
   `NO_CAPABILITY` (nicht `NO_PERMISSION`).
3. **Restricted** Sammlung, kein Eintrag → `read` und `write` scheitern weiterhin
   (`NO_PERMISSION`). Regressionsschutz für F-02-013.
4. Fremdes Team → weiterhin `NOT_FOUND` (keine Enumeration).
5. `collectionId === null` → team-lesbar wie bisher; Schreibverhalten gemäß Entscheidung
   §9 Frage 2 (explizit testen, egal wie sie ausfällt).
6. Liste vs. Einzelfall: jedes über `buildDocumentReadAccessPredicate` gelistete Dokument ist
   auch per `assertResourceAccess('read')` zugreifbar — und umgekehrt (A3).
7. `restrictedMode`-API-Key sieht nach der Änderung **nicht** mehr als vorher (A4).
8. Collab-Integration: Mitglied joint eine offene Sammlung mit `readOnly = false`.
9. **OC-5-Regression:** Dokument mit team-fremder/hängender `collectionId` → `read` **und**
   `write` scheitern für Nicht-Owner (`NO_PERMISSION`); vorher-Verhalten (`canReadDocument`
   → `true`) ist dokumentiert abgelöst. Owner behält Zugriff (Owner-Bypass).
10. Soft-gelöschte Collection: restricted bleibt restricted, offen bleibt offen
    (Kontinuität der `deletedAt`-Ignorierung, §5).

E2E (ergänzend, TD-2 beachten — die Suite ist derzeit gedriftet):
Eingeladenes Mitglied öffnet Dokument in offener Sammlung, Text bleibt sichtbar, Tippen wird
synchronisiert.

---

## 9. Offene Fragen (vor Baubeginn zu klären)

1. ~~**A4-Ergebnis**~~ — vorab geprüft und entwarnt (§6). Ein expliziter Aktor-Filter („nur
   Cookie-Session-Mitglieder") ist nach heutigem Stand **nicht** nötig; er bliebe die
   Rückfalloption, falls die Detailprüfung von `api-helpers.ts` doch eine Lücke zeigt.
2. **Schreib-Semantik für Dokumente ohne Sammlung (`collectionId IS NULL`) — einzige offene
   Semantik-Entscheidung.** Heute: team-lesbar, aber nur Owner-schreibbar (kein ACL-Weg führt
   zu einer Permission). Optionen:
    - **(a) wie offene Sammlung, `read_write`** — eine Regel ohne Sonderfall („nicht
      restricted ⇒ Team liest und schreibt"); solche Dokumente entstehen v. a. via MCP/API
      als Team-Inbox-Material. **Empfehlung.**
    - **(b) `read` für Team, Schreiben bleibt Owner-only** — konserviert das heutige
      Schreibverhalten, führt aber dauerhaft einen Sonderfall ein, der genau die Art
      Zwei-Wahrheiten-Drift begünstigt, die dieses Doc beseitigt.
3. **`TEAM_DEFAULT_PERMISSION` konfigurierbar?** Vorschlag: vorerst hart `read_write`, keine
   Einstellung — weniger Fläche, entspricht dem UI-Text. Später erweiterbar.
4. **Anzeige-Pfade:** Soll „Wer hat Zugriff" bei offener Sammlung künftig „ganzes Team" statt
   einer leeren Liste zeigen? Reine UI-Frage, blockiert den Bau nicht.
5. **Langfristig `collectionId NOT NULL`?** Wäre die strukturelle Antwort auf die
   Review-Rückfrage, ist aber ein eigenes Vorhaben: Backfill-Migration (Ziel-Collection für
   Bestandszeilen), FK-`onDelete` von `set null` auf ein anderes Verhalten, Vertragsänderung
   in interner API + MCP (`optional().nullable()` entfällt). Nicht Teil dieses Fixes.

---

## 10. Modell-Triage

Ebene 1 (A1–A4) ist Autorisierungslogik → Opus, zweiter Review-Durchlauf, PR mit
`security:`-Label (Root-`CLAUDE.md`, Abschnitt Security-Audits). A5/A6 sind Client-Robustheit
und UI → Sonnet ausreichend.
