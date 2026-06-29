# Audit: Gamification, Custom-Event-System & Notifications

- **Datum:** 2026-06-29
- **Anlass:** Übergreifende Funktionsprüfung der Gamification — ist alles korrekt verdrahtet
  (Events + Notifications)? Konkretes Symptom: **seit einiger Zeit keine Streak-Mitteilungen
  mehr.** Zusätzlich: funktioniert das Custom-Event-System überhaupt, und wie lässt es sich
  verbessern?
- **Methode:** Code-Lesung der Kernpfade + drei unabhängige Prüf-Perspektiven (Verdrahtung,
  Event-Bus, Streak-Regression). Alle tragenden Befunde am Code nachverifiziert (Datei:Zeile).
- **Scope:** `src/lib/server/gamification/**`, `src/lib/server/event-bus.ts` + Subscriber,
  `src/lib/server/services/notify*.ts`, alle `awardPoints`-/`bus.emit`-Aufruferstellen.

## Gesamturteil

Die **Engine** (`awardPoints`, Badge-Evaluation, `calculateStreak`) ist sauber und DB-getrieben.
Die **Verdrahtung** hat reale Lücken — die wichtigste erklärt direkt das gemeldete Streak-Symptom,
zwei HIGH-Befunde betreffen tote Features und verlorene Events bei stdio-MCP. Das Custom-Event-System
funktioniert im Web-Prozess korrekt, hat aber eine echte Lücke (stdio-MCP) und Verbesserungspotenzial.

---

## Das Streak-Symptom: Warum keine Mitteilungen mehr?

Der Notify-Pfad für Streaks ist **korrekt verdrahtet**: `streak_milestone` ist ein gültiger
DB-Enum-Wert, der Default-Kanal ist `inApp:true` (`notification-defaults.ts`), und
`dispatchGamificationNotifications` (`service.ts:408`) ruft `notify()` an der richtigen Stelle.
Die Mitteilung scheitert **nicht** an einem kaputten Pfad. Drei mögliche Ursachen, nach
Wahrscheinlichkeit:

### S-1 (MEDIUM, wahrscheinlichste Ursache) — Meilenstein-Deckungslücke

Streak-Mitteilungen feuern **nur** an exakt diesen Tagen:
`STREAK_MILESTONES = [3, 7, 14, 30, 60, 100, 180, 365]` (`gamification-levels.ts:24`,
`isStreakMilestone` = `includes`). Gate: `streakDaysAfter > streakDaysBefore && isStreakMilestone(...)`
(`service.ts:408`).

Folgen für einen **durchgehend aktiven** Nutzer:

- **Nach Tag 365 nie wieder** eine Streak-Mitteilung — es gibt keinen weiteren Meilenstein.
- **Zwischen** Meilensteinen Funkstille, und die Lücken wachsen: 30 → 60 → 100 → 180 → 365.

Das passt exakt zu „engagierter Nutzer, seit einiger Zeit nichts mehr": der letzte erreichbare
Meilenstein ist bereits passiert. Das ist `Deliberately kept sparse` (Code-Kommentar), inhaltlich
aber ein **Mangel**: die treuesten Nutzer bekommen am wenigsten Feedback. Empfehlung: periodische
Meilensteine jenseits 365 (z. B. alle 30/90/365 Tage rollierend) oder eine „Streak gehalten"-Mitteilung
in größeren Intervallen.

### S-2 (zu prüfen) — Per-Nutzer-Kanal-Override `streak_milestone.inApp = false`

`notify()` gated jeden Kanal über die aufgelösten Präferenzen (`notify.ts:90-95`). Hat **dieser**
Nutzer `streak_milestone` in den Notification-Einstellungen (In-App) deaktiviert — oder kam ein
solcher Override durch die beta.22-Matrix-Migration herein — verstummen **nur** Streaks, während
alle anderen Notifications weiterlaufen. Das ist die einzige Hypothese, die ein **streak-spezifisches**
Verstummen ohne sonstige Ausfälle erklärt. **Diagnose:** Notification-Präferenzen des Nutzers für
`streak_milestone` prüfen; Logs nach `notify() dispatched` mit `type:"streak_milestone"` / `inApp:`
durchsuchen.

> Hinweis: Die beta.22-Privacy-Migration hat **E-Mail und Web-Push** für alle Bestandszeilen
> zwangsweise abgeschaltet (In-App blieb an). Wer Streaks früher per Mail/Push bekam, muss diese
> Kanäle in den Einstellungen neu aktivieren.

### S-3 (widerlegt) — Points-Expiry bricht die Streak

Migration `0044_gamification_points_expiry.sql` fügt nur eine Spalte + Index hinzu, **löscht keine
`point_events`**. Expiry ist ein reiner WHERE-Filter für XP/Leaderboard; `calculateStreak`
(`service.ts:142`) filtert nicht auf Expiry. Es gibt keinen Cron, der Events löscht. Die Streak ist
von Expiry **entkoppelt** — kann das Symptom nicht verursachen.

---

## Gamification-Verdrahtung

### G-1 (HIGH) — Drei Punkte-Regeln & fünf Badges sind tot (kein `awardPoints`-Aufruf)

Verifiziert per repo-weitem Grep — kein Aufruf existiert für:

- **`comment_created`** (Regel `badges.ts:361`, 10 P) — `comments.create/+server.ts` ruft **kein**
  `awardPoints`. Badges `first_comment`, `ten_comments` (`badges.ts:152`) unerreichbar.
- **`document_updated_other`** (Regel `badges.ts:368`) — die Update-Route übergibt **immer**
  `'document_updated'` (`documents.update/+server.ts:70`), nie die „andere"-Variante. Badge
  `team_helper` unerreichbar.
- **`knowledge_maintained`** (Regel `badges.ts:375`) — kein Aufruf. Badges `knowledge_keeper`,
  `knowledge_keeper_50` unerreichbar.

**Auswirkung:** 5 von 24 Badges können von niemandem je verdient werden; drei beworbene Punktquellen
sind toter Config-Code. **Empfehlung:** entweder die fehlenden Aufrufe ergänzen (`comment_created`
in `comments.create`; `document_updated_other` wenn `doc.createdById !== actor.userId`;
`knowledge_maintained` beim Editieren alter Dokumente) oder Regeln + Badges entfernen. Ein Test, der
jede Regel-/Badge-`action` gegen die real aufgerufenen Actions prüft, blockiert die Drift künftig.

### G-2 (MEDIUM) — Keine Transaktion: Cooldown/Tageslimit per Race umgehbar, Badge-Bonus doppelt

`awardPoints` (`service.ts:222-338`) führt opt-out → rule → cooldown-read → daily-count → streak-before
→ insert → badges → streak-after als **getrennte Queries ohne umschließende Transaktion** aus.

- **Cooldown/Tageslimit-Bypass:** Zwei parallele Requests lesen beide vor dem jeweils anderen Insert
  → beide sehen „erlaubt" → beide schreiben (`service.ts:242-289`). Doppelklick/paralleler Tab umgeht
  `cooldownMinutes`/`maxPerDay`.
- **Badge-Bonus doppelt (verifiziert):** In `awardBadge` (`service.ts:~529`) ist der `userBadges`-Insert
  `onConflictDoNothing`, der **Bonus-Punkte-Insert läuft aber bedingungslos danach** — er prüft nicht,
  ob das Badge wirklich neu war (`.returning()` wird nicht ausgewertet). Zwei gleichzeitige Awards →
  Bonus-XP doppelt (z. B. `streak_30` +500 zweimal).

**Empfehlung:** Award in `db.transaction(...)` kapseln (Signatur erlaubt `tx`); Cooldown/Tageslimit über
`SELECT … FOR UPDATE` oder Unique-Index pro `(userId, action, day)`; Bonus-Insert nur ausführen, wenn der
`userBadges`-Insert tatsächlich eine Zeile zurückgab.

### G-3 (MEDIUM) — Stilles Fehler-Schlucken ohne Infra-Eskalation

`service.ts:339-346`: jeder Fehler → `logger.error` + `return EMPTY_RESULT`. Der Aufrufer sieht ein
„erfolgreiches" Null-Ergebnis und antwortet `200 OK`. Eine DB-Störung in `awardPoints` ist für Client
und Error-Tracker unsichtbar (verstößt gegen `routes/CLAUDE.md`: Infra-Fehler nie still schlucken).
`EMPTY_RESULT` maskiert zudem „keine Regel" / „opt-out" / „Exception" als identisch. **Empfehlung:**
im catch Domain- von Infra-Fehlern trennen, Infra an `getErrorTracker().capture` melden (User-Flow darf
unbeeinflusst bleiben, aber observierbar werden).

### G-4 (LOW) — Level-up-Erkennung ignoriert Badge-Bonus-Punkte

`service.ts:317`: `xpAfter = xpBefore + totalPoints` enthält **nicht** die frisch eingefügten
Badge-Bonus-Punkte. Überschreitet erst der Bonus eine Level-Grenze, wird der Level-up nicht erkannt und
keine `level_up`-Notification gefeuert. **Empfehlung:** `xpAfter` nach der Badge-Auswertung erneut über
`getUserXP` lesen.

### G-5 (LOW) — Zwei unabgestimmte Streak-Schwellenlisten

Streak-**Badges**: 7/30/**90** (`badges.ts:118-149`). Streak-**Meilenstein-Notifications**:
3/7/14/30/60/100/180/365. → Bei 90 Tagen feuert nur `badge_earned`, keine `streak_milestone`; bei
3/14/60/100/180/365 feuert eine Mitteilung ohne zugehöriges Badge. Kein Bug, aber Drift-Gefahr.
**Empfehlung:** beide Listen aus einer gemeinsamen Quelle ableiten.

### G-6 (INFORMATIONAL) — `document_unpublished` als Farming-Vektor / `daily_active` nur im Browser

- Publish (+30) **und** Unpublish (+5) geben Punkte, Cooldown 0 (`documents.publish/+server.ts:73`) →
  Toggeln farmt XP ohne Inhalt. Niedriger ansetzen oder Cooldown.
- `daily_active` feuert nur bei Browser-Navigation (nicht `/api/`, `/_app/`). Reine API-/MCP-Nutzer
  bekommen den dedizierten Tagespunkt nie; ihre Streak lebt nur von Dokument-Actions (zählt trotzdem in
  `calculateStreak`). Bewusst möglich, aber undokumentiert.

### G-7 (INFORMATIONAL / DOC) — `gamification/CLAUDE.md` beschreibt eine nicht existierende Architektur

`src/lib/gamification/CLAUDE.md` behauptet: Points in einem Event-Bus-**Subscriber** (`server/subscribers/`),
**YAML-Config** (`points.yaml`/`badges.yaml`), Cache-TTL **5 min**. Tatsächlich: `awardPoints` ist ein
**Direktaufruf** aus den Routen, es gibt **keinen** Gamification-Subscriber und **keine** YAML (Config liegt
in DB + `badges.ts`), Cache-TTL ist **60 s**. Die **Doku** ist falsch (der Direktaufruf ist hier sogar das
saubere Modell). **Empfehlung:** CLAUDE.md an die Realität anpassen.

---

## Custom-Event-System (`event-bus.ts`)

**Topologie:** Web/SSR-Prozess registriert die 3 Subscriber (`hooks.server.ts:42-48`) und startet die
BullMQ-Worker **in-process** (`startWorkers()` im Bootstrap). Emitter, Subscriber und Worker teilen sich
also einen Prozess; die eigentliche Durability liegt eine Schicht tiefer in **BullMQ/Redis**. Der Bus ist
nur die ~ms-Brücke von `emit` bis `queue.add`. Der globalThis-Singleton ist korrekt (HMR-safe),
Fehler-Isolation via `Promise.allSettled` + per-Subscriber-`try/catch` ist sauber, alle `AppEvent`-Typen
werden erschöpfend behandelt.

### Funktioniert es? — Ja, im Web-Prozess. Eine reale Lücke:

### E-1 (HIGH) — stdio-MCP emittiert in eine leere Registry → Events verloren

Der stdio-MCP-Prozess (`src/mcp-server/index.ts`, `yarn mcp`, Claude Desktop/Cursor) importiert
`hooks.server.ts` nie → **registriert keine Subscriber**. Seine Tool-Handler rufen aber `emitDocumentCreated`
/ `emitDocumentContentUpdated` direkt (`mcp/server.ts`, `brain-tools.ts`).

- **Body-Writes** sind gedeckt: im Remote-Modus (`ORIMORA_API_URL`) laufen sie über
  `/api/internal/body-command`, das im **App-Prozess** re-emittiert (verifiziert: `body-command/+server.ts:124-127`).
- **`document.created` (create_document), publish, delete, Tag-Änderungen** über stdio-MCP gehen **nicht**
  über die RPC-Brücke. Ihr `bus.emit` läuft über eine leere Registry → **still verworfen**. Für stdio-MCP-Nutzer
  feuern Outbound-Webhooks, push-auto-send und git-mirror bei diesen Operationen **nie**. (Der Kommentar in
  `document-events.ts`, „jede Schreibfläche, auch MCP, feuert dieselben Events", gilt nur für HTTP-MCP + body-RPC.)

**Empfehlung (P1):** alle stdio-Schreibpfade über die App-RPC routen (analog zur body-command-Brücke), sodass
create/publish/delete im App-Prozess emittieren. Zusätzlich billig & unabhängig: `emit` **fail-loud** machen —
einmal pro Prozess warnen, wenn ein nicht-internes Event in eine leere Registry läuft.

**Status (PR-7, teilweise):** Der **fail-loud-Guard ist umgesetzt** (`event-bus.ts`: `emit` warnt einmal
pro Prozess bei leerer Registry; Test in `event-bus.test.ts`) — der Verlust ist damit **sichtbar** statt
still. Der **eigentliche Fix (stdio-Events über einen App-RPC) ist bewusst offen**: ein neuer interner
RPC, der ausgehende Webhooks/Push auslöst, ist sicherheitssensibel (Auth-Re-Check wie bei body-command)
und gehört — wie der Body-Pfad — in eine eigene Design-/Threat-Doc, nicht in einen Ad-hoc-Schnellschuss.
Empfohlen als eigener, designter PR.

### E-2 (MEDIUM) — Verlustfenster zwischen `emit` und `enqueue`, ohne Retry

`push-auto-send` und `git-mirror` machen **vor** dem BullMQ-Enqueue einen DB-`SELECT` (Opt-Ins bzw.
Collection/Connections). Schlägt der transient fehl oder crasht der Prozess im ms-Fenster vor `queue.add`,
ist das Event weg — `allSettled` loggt nur, kein Retry/Dead-Letter, der Request ist längst zurück.
**Empfehlung (P2):** den DB-Read **in den BullMQ-Job verschieben** — Subscriber enqueuet sofort einen leichten
Job `{teamId, documentId, trigger}`, der Worker (hat bereits `attempts:5`) liest dann. So erbt der Read die
Retry-Semantik.

### E-3 (LOW) — `db: DbOrTx` im Event ist ein Footgun

`AppEvent` trägt `db: DbOrTx`, Subscriber lesen **async nach Request-Rückkehr**. Heute übergeben alle Emitter
`locals.db` (Pool) nach dem Commit → sicher. Würde aber jemand innerhalb `db.transaction(tx => …)` mit `tx`
emittieren, läse der Subscriber auf einer bereits committeten/zurückgerollten Transaktion. **Empfehlung (P4):**
Event-Typ auf `db: Db` (Pool) verengen.

### Verbesserungen (priorisiert)

1. **P1 — E-1 schließen** (stdio-Schreibpfade über App-RPC; fail-loud bei leerer Registry).
2. **P2 — E-2 entschärfen** (DB-Read in den Job verschieben → erbt Retry/Backoff).
3. **P3 — Observability:** `emit`-Metriken (Events/Typ, Subscriber-Fehler/Typ; low-cardinality),
   `correlationId` aus dem Request-Context statt frisch in `emit` erzeugen.
4. **P4 — `DbOrTx` → `Db` verengen.**
5. **P5 — BullMQ als Event-Transport: bewusst NEIN.** Der In-memory-Bus ist richtig, _weil_ er bereits in
   BullMQ mündet (Webhook `attempts:5`, push, git-mirror, debounced sind dort persistent/retried). Eine zweite
   Redis-Queue brächte nur einen Hop + Ordering/Idempotenz-Sorgen. Lohnt nur, falls die Worker je aus dem
   Web-Prozess herausgelöst werden. Empfehlung: die Design-Annahme (Emitter+Subscriber+Worker = ein Prozess;
   Durability = BullMQ dahinter) **dokumentieren** (ADR/Kommentar).

---

## Severity-Übersicht

| ID  | Sev        | Kurz                                                                                             |
| --- | ---------- | ------------------------------------------------------------------------------------------------ |
| G-1 | HIGH       | 5 Badges + 3 Punkte-Regeln tot (kein `awardPoints`-Aufruf)                                       |
| E-1 | HIGH       | stdio-MCP emittiert in leere Registry → create/publish/delete-Events verloren                    |
| S-1 | MEDIUM     | Streak-Meilensteine zu spärlich → engagierte Nutzer bekommen nichts mehr (das gemeldete Symptom) |
| G-2 | MEDIUM     | Kein Transaktions-Wrapper → Cooldown/Tageslimit-Race + doppelter Badge-Bonus                     |
| G-3 | MEDIUM     | Stilles Fehler-Schlucken in `awardPoints` ohne Infra-Eskalation                                  |
| E-2 | MEDIUM     | Verlustfenster `emit`→`enqueue` ohne Retry (push/git-mirror)                                     |
| S-2 | (Diagnose) | Per-Nutzer-Kanal-Override `streak_milestone.inApp=false` prüfen                                  |
| G-4 | LOW        | Level-up ignoriert Badge-Bonus-Punkte                                                            |
| G-5 | LOW        | Streak-Badge-Schwellen (7/30/90) ≠ Meilensteine                                                  |
| E-3 | LOW        | `db: DbOrTx` im Event-Typ (Footgun)                                                              |
| G-6 | INFO       | `document_unpublished`-Farming; `daily_active` nur im Browser                                    |
| G-7 | INFO/DOC   | `gamification/CLAUDE.md` beschreibt nicht existierende Architektur                               |
| S-3 | widerlegt  | Points-Expiry bricht Streak — nein, löscht keine Events                                          |

## Empfohlene Reihenfolge

1. **Streak-Symptom verifizieren** (S-2: Präferenzen/Logs des betroffenen Nutzers prüfen) und
   **S-1 beheben** (Meilensteine jenseits 365 / periodische Streak-Mitteilung) — beantwortet die
   ursprüngliche Frage.
2. **E-1** (stdio-MCP-Events) und **G-1** (tote Badges/Regeln) — beides HIGH, Verdrahtungslücken.
3. **G-2 + G-3** (Transaktion + Fehler-Eskalation), **E-2** (Retry-Fenster).
4. Kleinkram: G-4, G-5, E-3, G-6, **G-7 (Doku korrigieren)**.

> Keine Code-Änderungen vorgenommen — reines Audit.
