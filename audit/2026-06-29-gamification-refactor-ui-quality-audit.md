# Code-Quality- & Security-Audit — Gamification-Refactor + Doc-UI-Redesign

- **Datum:** 2026-06-29
- **Reviewer:** Claude (Opus 4.8), architektur-/SoC-/security-fokussiert
- **Scope:** Der `origin/main..dev`-Delta (35 Commits, 60 Dateien, +3274/−1617) — die
  Änderungen **nach** dem letzten Main-Lift. Schwerpunkt auf dem substanziellen
  Backend-Block (Gamification-Refactor PR-1…7), leichterer Pass über die Doc-UI-Logik.
- **Explizit ausgeklammert:** Body-Write-/Auth-/MCP-Features (B1/B2, Model-A-Auth, RPC) —
  **bereits in `main`** und im vorigen `/security-review` abgedeckt. Reine `style(...)`-CSS-
  Commits (Theme/Tokens/Layout) — nur Stichprobe, keine Logik.
- **Methode:** echter Code-Read aller fünf Gamification-Module, `event-bus.ts`, Migration
  0099, Route-Verdrahtung (`documents.update`, `comments.create`, `documents.publish`,
  `hooks.server.ts` daily_active, `leaderboard/+page.server.ts`) sowie der Doc-UI-Logik
  (`DocMetaBar`-Snippet-Injektion, Fokusmodus-`$effect` + Persist-Guard, `autosizeTitle`).
  `yarn lint` + `build` grün auf dem gepushten Stand (`67e1131`).

## Severity-Taxonomie

HIGH (sofort) · MEDIUM (vor nächstem Release) · LOW (Backlog) · INFORMATIONAL (Notiz).

## Remediation-Status (2026-06-29, alle am selben Tag behoben)

- **M-1 — behoben:** `getLeaderboard` E-Mail-frei; Admin-Tabelle nutzt dedizierte
  `getGamificationUserOverview`. Fallback `nav_unnamed_user`.
- **L-1 — behoben:** `resetUserPoints` in einer Transaktion.
- **L-2 — behoben:** In-Process-Throttle (1h) für `daily_active` im Hook.
- **L-3 — behoben:** Streak einmal post-insert + an `evaluateBadges` übergeben; XP exakt abgeleitet.
- **L-4 — behoben:** `--editor-sticky-top` dynamisch aus der gemessenen Balkenhöhe (ResizeObserver).
- **I-1 / I-4 — behoben:** `calculateStreak` nach `gamification-config` verschoben; toter Kommentar weg.
- **I-2 — akzeptiert:** Multi-Instance-Cache-Staleness durch 60s-TTL begrenzt, bewusst.
- **I-3 — bestätigt:** Event-Bus-Warn ist korrekt non-fatal, keine Änderung nötig.

14 Gamification-Tests grün, svelte-check 0 Fehler, `yarn lint` + `build` grün.

---

## Findings

### MEDIUM

#### M-1 — Leaderboard exponiert E-Mail aller Teammitglieder an den Client (PII / Datenminimierung)

- **Ort:** `gamification-queries.ts:getLeaderboard` (selektiert `users.email`) →
  `leaderboard/+page.server.ts` gibt `board` 1:1 an den Client → `leaderboard/+page.svelte:95`
  rendert `{entry.name || entry.email}`.
- **Problem:** Die E-Mail **jedes** Leaderboard-Eintrags liegt im Client-Payload — auch für
  Nutzer **mit** Namen, wo sie nie angezeigt wird. Für namenlose Nutzer wird die E-Mail sogar
  sichtbar als Anzeigename gerendert. Jedes Teammitglied, das das Leaderboard öffnet, erhält
  die E-Mail-Adressen aller anderen. Verstößt gegen die Datenminimierung (Root-`CLAUDE.md`
  „Datenschutz/DSGVO": „PII nicht … streuen, ohne dass es nötig ist").
- **Einordnung:** team-scoped (kein Cross-Tenant-Leak), daher MEDIUM, nicht HIGH.
- **Remediation:** `email` aus `getLeaderboard` entfernen; serverseitig einen sicheren
  Fallback-Anzeigenamen bilden (z. B. `name ?? m.leaderboard_anonymous()` oder den
  Local-Part maskiert), sodass nie eine Roh-E-Mail an den Client geht.
- **Triage:** Sonnet (klein, lokal). Test: Leaderboard-Query-Output enthält kein `email`.

### LOW

#### L-1 — `resetUserPoints` löscht zwei Tabellen ohne Transaktion (Atomicity, M-4)

- **Ort:** `gamification-admin.ts:138` — `delete(pointEvents)` dann `delete(userBadges)`,
  nicht in einer Transaktion.
- **Problem:** Schlägt der zweite `DELETE` fehl, bleibt ein inkonsistenter Zustand (Punkte
  weg, Badges bleiben). Verletzt die DB-Regel „jeder Multi-Table-Write in einer Transaktion".
  Admin-Aktion, niedrige Frequenz → LOW, aber regelwidrig.
- **Remediation:** Beide `DELETE`s in `db.transaction(...)` kapseln.
- **Triage:** Sonnet.

#### L-2 — `daily_active` startet pro Navigation eine Award-Transaktion (Last)

- **Ort:** `hooks.server.ts:279` — fire-and-forget `awardPoints(DAILY_ACTIVE)` bei jeder
  Nicht-API-Navigation.
- **Problem:** Fire-and-forget blockt die Response nicht (gut), aber `awardPoints` führt
  trotzdem bei **jeder** Navigation eine Opt-out-Query + eine Transaktion mit
  `pg_advisory_xact_lock` + Cooldown-Query aus — selbst wenn der 23h-Cooldown sofort blockt.
  Auf Last messbarer DB-/Lock-Overhead für einen No-op.
- **Remediation:** Billiger Vorab-Kurzschluss vor der Transaktion (z. B. prozesslokaler
  „last daily_active per user"-Timestamp-Cache analog zu den 60s-Config-Caches), der die
  Transaktion an den meisten Navigationen ganz vermeidet.
- **Triage:** Sonnet/Opus (Cache-Korrektheit bedenken).

#### L-3 — `awardPoints` berechnet Streak/XP doppelt im gehaltenen Advisory-Lock

- **Ort:** `gamification-engine.ts` — `calculateStreak` (175, 195) und `getUserXP` (178, 196)
  je zweimal innerhalb der Lock-Transaktion; `calculateStreak` ist ein schweres
  Window-Function-Query. Innerhalb eines Tages ist `streakAfter == streakBefore` (der Insert
  betrifft „heute", das meist schon aktiv ist).
- **Problem:** Mehr Last + längere Lock-Haltezeit als nötig pro Award.
- **Remediation:** `streakDaysAfter` aus `streakDaysBefore` ableiten (nur neu rechnen, wenn
  der Insert den ersten Event des Tages war), bzw. XP-After = XP-Before + totalPoints +
  Badge-Bonus statt Re-Query. Korrektheit vor Optimierung absichern.
- **Triage:** Opus (Streak-Kantenfälle).

#### L-4 — `--editor-sticky-top` bleibt hartkodiert (Mobile provisorisch)

- **Ort:** `doc/[id]/+page.svelte` — `--editor-sticky-top: 60px` (Desktop) / `60px` (Mobile,
  als provisorisch kommentiert). Der dynamische Offset war als „Batch 3" geplant, wurde mit
  dem Toolbar-Hoist verworfen.
- **Problem:** Auf Mobile bricht die gemergte Topbar in ~2 Reihen um → der Offset stimmt
  dort nicht exakt, die Editor-Toolbar kann beim Scrollen leicht überlappen/klaffen.
- **Remediation:** Offset aus der realen Balkenhöhe ableiten (ResizeObserver / `$derived`),
  oder bewusst als bekannte Mobile-Schwäche dokumentieren.
- **Triage:** Sonnet.

### INFORMATIONAL

- **I-1 (SoC-Nit):** `calculateStreak` (reiner Read) liegt in `gamification-engine` (dem
  Write-Pfad-Modul) und wird von `gamification-queries` importiert → koppelt `queries → engine`
  nur für einen Read. Verschieben nach `gamification-config` (oder ein gemeinsames Read-Modul)
  hielte die Abhängigkeitspfeile ausschließlich auf `config` gerichtet.
- **I-2:** Prozess-globale Caches (`teamConfigCache`, `ruleCache`) invalidieren nur lokal; in
  Multi-Instance-Deploys bis zu 60s Staleness nach Admin-Edits. Durch die TTL begrenzt und
  bewusst — akzeptabel, hier nur dokumentiert.
- **I-3:** Event-Bus „fail-loud on empty registry" (PR-7) ist ein **einmaliger Warn-Log**, kein
  `throw` → korrekt nicht-fatal, kein Blast-Radius. Bestätigt.
- **I-4:** Toter Doc-Kommentar-Header „Streak calculation" am Ende von `gamification-config.ts`
  (die Funktion lebt jetzt im Engine). Aufräumen.

---

## Architektur / SoC / Monolithen-Urteil

**Der Gamification-Refactor ist ein echter Gewinn, kein Umetikettieren.**

- `service.ts` (900 Z., God-File) → fünf kohäsive Module: `config` (Caches/Expiry/Seeding,
  Blatt), `engine` (Award-Write-Pfad + dessen Reads, 479 Z.), `queries` (UI-Reads), `admin`
  (CRUD/Manual-Awards), `actions` (Registry). **Abhängigkeitsgraph azyklisch**:
  `config ← engine ← {queries, admin}`. Einzige Reibung: I-1.
- **Kein neuer Monolith:** größtes Modul `engine.ts` 479 Z. (unter dem 500-Budget), inhaltlich
  zusammenhängend. File-Size-Gate grün.
- **Action-Registry + `lint:gamification-actions`-Gate** ist ein starkes Muster: Producer,
  Point-Rules und Count-Badges referenzieren dieselben Konstanten → Tippfehler/vergessene
  Producer werden zum Compile-/CI-Fehler.
- **Korrektheit/Nebenläufigkeit solide:** `awardPoints` serialisiert per
  `pg_advisory_xact_lock` pro (user, action), Cooldown/Daily-Limit **und** alle Writes in einer
  Transaktion; Badge-Bonus idempotent über `onConflictDoNothing().returning()`-Gate (kein
  Doppel-Bonus); Fehler werden geloggt **und** eskaliert, bleiben aber für den User-Flow
  non-fatal. Notifications feuern korrekt **nach** Commit über den Pool-Handle.

## Security-Urteil

- **Keine IDOR/Authz-Lücke** in den Gamification-Pfaden: Awards sind actor-scoped
  (`user.id`/`user.teamId` aus der Session), Admin-Mutationen kapseln die bewachten Tabellen
  über Repositories und sind laut Routen-Kommentaren capability-gated (`settings.gamification`).
- **Migration 0099** löscht ausschließlich die exakte Test-Signatur (`expiry_test_badge_%`),
  ist idempotent (DELETE ohne Match = No-op) und kollateralfrei — safe für den Main-Lift.
- **Route-Verdrahtung** feuert Awards best-effort/non-blocking nach der autorisierten
  Hauptoperation; `awardPoints` wirft nie. Gamification ist bewusst **kein** Bus-Event
  (direkter Call) — konsistent mit der dokumentierten Variante-B-Entscheidung.
- **Einziges echtes Security-/Datenschutz-Finding:** M-1 (Leaderboard-E-Mail-Exposition).

## Empfohlene Reihenfolge

1. **M-1** (PII — vor nächstem Release; klein).
2. **L-1** (Atomicity-Regel; klein).
3. **L-2 / L-3** (Last/Lock — bündeln, wenn die Gamification-Hot-Path-Performance angefasst wird).
4. **L-4 / I-1 / I-4** (Backlog/Aufräumen).

## Doc-UI-Redesign (Sekundär-Pass)

Überwiegend CSS/Markup ohne Security-Relevanz. Geprüfte Logik ist sauber:
`DocMetaBar` injiziert die Breadcrumb als `Snippet`-Prop (Komponente bleibt generisch);
der Fokusmodus-`$effect` schließt das rechte Panel und der Persist-Guard (`if (zen.active)
return`) bewahrt die Tab-Präferenz korrekt über alle Kanten; `autosizeTitle` räumt seinen
Listener im `destroy` auf. Einziger offener Punkt: L-4.
