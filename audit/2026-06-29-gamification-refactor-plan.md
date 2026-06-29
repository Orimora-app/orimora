# Refactoring-Plan: Gamification — Architektur, Verdrahtung, UI

- **Datum:** 2026-06-29
- **Grundlage:** `audit/2026-06-29-gamification-events-notifications-audit.md` (Findings G-1…G-7,
  E-1, S-1…S-3). Dieses Doc ist der **Plan**, kein Code. Sequenz analog zur `documents.ts`-Zerlegung
  (gated PRs, je grün, Baseline real senken).
- **Leitlinie:** Zeilenzahl ist ein **Warnsignal, kein Ziel.** Maßstab ist Trennung der
  Verantwortlichkeiten, eine gemeinsame Quelle der Wahrheit für „was ist passiert", und dass keine
  Verdrahtung mehr vergessen werden kann. Korrektheits-Findings werden beim Umbau mitbehoben.

## Ausgangsdiagnose (verdichtet)

- **`service.ts` = 900 Z.**, baseline-eingefroren, sechs Verantwortlichkeiten (Engine, Read-Queries,
  Admin-CRUD, Config-Cache, Notification-Dispatch, Seeding) → Monolith.
- **Stringly-typed Actions**, roh in ~10 Routen **und** in `badges.ts` dupliziert; **keine** zentrale
  Registry, obwohl das Projekt das Muster bereits hat (`services/audit-actions.ts` → `AUDIT_ACTIONS`).
  Daraus entstand G-1 (5 unerreichbare Badges, 3 tote Regeln).
- **Doppelte, unkoordinierte Produzenten-Verdrahtung:** pro Route `bus.emit('document.created')`
  **und** `awardPoints('document_created')` nebeneinander — zwei Vokabulare für dasselbe Faktum.

## A. Ziel-Architektur (Entscheidungen)

### D-1 — Zentrale, typisierte Action-Registry (Fundament)

Eine Quelle der Wahrheit für jede gamifizierbare Aktion, analog `AUDIT_ACTIONS`:

```ts
export const GAMIFICATION_ACTIONS = {
	DAILY_ACTIVE: 'daily_active',
	DOCUMENT_CREATED: 'document_created',
	COMMENT_CREATED: 'comment_created',
	// …
} as const;
export type GamificationAction = (typeof GAMIFICATION_ACTIONS)[keyof typeof GAMIFICATION_ACTIONS];
```

- `awardPoints(action: GamificationAction, …)` statt `string` → Tippfehler/Drift werden zum
  Compile-Fehler.
- `DEFAULT_POINT_RULES` und `DEFAULT_BADGES.conditionEvent` ziehen aus derselben Registry.
- **Gate (`scripts/check-gamification-actions.mjs`, blockierend):** jede Regel-/Badge-`conditionEvent`
  muss von mindestens einem realen `awardPoints`-Aufrufer produziert werden — und umgekehrt. Das
  schließt die **G-1-Klasse strukturell** (tote Regeln/Badges können nicht mehr unbemerkt entstehen).

### D-2 — Verhältnis zum Event-Bus (die zentrale Entscheidung)

**Befund vorab:** Der Bus ist bewusst „Variant B" — externe, fire-and-forget, mehrfach-konsumierte,
über BullMQ durable Side-Effects. Gamification braucht das **Gegenteil**: ein **synchrones** Ergebnis
(XP/Badges in der HTTP-Response → XpBar), single-consumer, in-request. **Gamification gehört daher
NICHT pauschal als Subscriber an den Bus** — das würde gegen den Zweck des Busses arbeiten und die
synchrone XP-Rückgabe brechen. Der Bus hat seinen Grund; dieser Grund ist genau das Argument gegen
ein Aufzwingen.

Das eigentliche Problem ist die **duplizierte Produzenten-Verdrahtung**, nicht der Direktaufruf.
Zwei Optionen, es aufzulösen:

- **Option B (empfohlen) — geteilte Aufruf-Naht.** Pro mutierender Operation **ein** Helfer, der
  beides koordiniert: `recordDomainMutation(db, actor, action, entity)` ruft synchron `awardPoints`
  (gibt Gamification-Meta für die Response zurück) **und** emittiert das Bus-Event. Ein Vokabular
  (D-1), ein Aufrufpunkt pro Route, kein „Award vergessen" mehr, synchrone XP bleibt. Niedrigstes
  Risiko, behebt G-1/Duplikation.
- **Option A — voller Bus.** Gamification wird Subscriber auf `document.*`; XP-Feedback wird
  **eventual** (XpBar via SSE/Refetch nachgezogen). Architektonisch am entkoppeltsten, aber ändert
  das UX-Timing (kein Sofort-XP in der Response) und verlagert Gamification in den fire-and-forget-
  Pfad mit dem E-2-Verlustfenster. Nur sinnvoll, wenn Sofort-XP bewusst aufgegeben wird.

> **Entscheidung (festgelegt): Option B.** Begründung aus dem Gesamtblick:
>
> - **Nutzer:** Gamification lebt von unmittelbarer Belohnung. B behält Sofort-XP/Toast/Badge im
>   Moment der Aktion. A würde sie verzögern/verlieren und über das **E-2-Verlustfenster**
>   (fire-and-forget, kein Retry) sogar einen Streak-Tag kosten können — ausgerechnet bei den
>   treuesten Nutzern.
> - **Applikation:** Der Bus ist bewusst auf externe, BullMQ-durable, mehrfach-konsumierte
>   Side-Effects beschränkt (Variant B). Gamification ist single-consumer, in-request, mit
>   Rückgabewert — ein Mismatch zum Bus. A müsste eigene Durability nachbauen (mehr Komplexität,
>   weniger Feedback) und widerspräche der bewussten Variant-B-Entscheidung.
> - A käme nur in Frage, falls die Worker je aus dem Web-Prozess herausgelöst **und** Sofort-XP
>   bewusst aufgegeben würden — beides heute nicht der Fall.

### D-3 — `service.ts` zerlegen (nach dem `documents.ts`-Playbook)

| Modul                     | Inhalt                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `gamification-engine.ts`  | `awardPoints`, `calculateStreak`, `getStreakBonus`, `evaluateBadges`, `awardBadge`                                             |
| `gamification-queries.ts` | `getUserXP`, `getLeaderboard`, `getBadgeProgress`, `getPointHistory`, `getGamificationStats`, `getUserBadges`                  |
| `gamification-admin.ts`   | `upsert/deletePointRule`, `upsert/deleteBadge`, `setTeam…`, `adminAwardPoints`, `resetUserPoints`, `setUserGamificationOptOut` |
| `gamification-config.ts`  | Rule-/Team-Config-Cache (`getCachedRule`, `invalidate*`), `seedBadges`                                                         |
| `gamification-notify.ts`  | `dispatchGamificationNotifications` (heute **in** der Engine → entkoppeln)                                                     |

Kein Re-Export-Barrel (Projektregel); Importstellen direkt umhängen.

### D-4 — Korrektheits-Fixes beim Umbau mitziehen

- **G-2:** `awardPoints` in `db.transaction(...)` kapseln; Cooldown/Tageslimit per `… FOR UPDATE` oder
  Unique-Index `(userId, action, day)`; Badge-Bonus-Insert nur, wenn der `userBadges`-Insert wirklich
  eine Zeile zurückgab (`.returning()` prüfen) → kein doppelter Bonus.
- **G-3:** im catch Domain- von Infra-Fehlern trennen; Infra an `getErrorTracker().capture`.
- **G-4:** `xpAfter` nach der Badge-Auswertung via `getUserXP` neu lesen (Badge-Bonus zählt für Level-up).
- **G-5 + S-1:** Streak-Badge-Schwellen und Notification-Meilensteine aus **einer** Liste ableiten;
  Meilensteine jenseits 365 ergänzen (rollierend, z. B. alle 90/365 Tage) → die treuesten Nutzer
  bekommen wieder Feedback (das gemeldete Symptom).
- **E-1 (separater Track):** stdio-MCP-Schreibpfade (create/publish/delete) über die App-RPC routen,
  damit ihre Events nicht in eine leere Subscriber-Registry laufen; `bus.emit` fail-loud bei leerer
  Registry. Berührt MCP/Bus, nicht reine Gamification → eigener PR.

## B. Gated PR-Sequenz

> **Umsetzungsstand (2026-06-29):** PR-1 ✅ (`2d57062`), PR-2 ✅ (`8722e96`), PR-3 ✅ (`5c94369`),
> PR-6 ✅ (`98cfaa5`), PR-5 ✅ (`9261f75`). **PR-4 herabgestuft/übersprungen** — sein Hauptargument
> („kein Award vergessen") ist durch das PR-1-Gate bereits gelöst; die Bus/Award-Dopplung existiert
> nur in 3 Routen mit route-spezifischer Koordination, eine generische Naht wäre dort eine
> schlechtere Abstraktion. **PR-7 teilweise:** fail-loud-Guard für die leere Registry umgesetzt
> (macht den E-1-Verlust sichtbar); der eigentliche stdio-Event-RPC bleibt offen als eigener,
> designter PR (sicherheitssensibel — neuer auth'd RPC, der Webhooks/Push auslöst). Reihenfolge
> wurde wert-/risikogetrieben angepasst (PR-6 vor PR-4/5 vorgezogen, da es das gemeldete
> Streak-Symptom S-1 behebt). `service.ts` als Datei entfällt; 4 Module statt 5 (Notify-Dispatch
> bewusst in die Engine gefaltet — einziger Aufrufer).

1. **PR-1 (Fundament):** Action-Registry (D-1) + blockierendes Gate. Schließt G-1-Klasse. Risiko: niedrig. ✅
2. **PR-2 (Verdrahtungslücken):** fehlende Produzenten ergänzen (`comment_created`,
   `document_updated_other`, `knowledge_maintained`) **oder** tote Regeln/Badges entfernen — bewusste
   Produktentscheidung. Risiko: niedrig.
3. **PR-3 (Korrektheit):** Transaktion + idempotenter Badge-Bonus (G-2), Fehler-Eskalation (G-3),
   Level-up-XP (G-4). Risiko: mittel (Engine-Kern; testgedeckt).
4. **PR-4 (Naht):** `recordDomainMutation`-Helfer (D-2 Option B) — Routen auf einen Aufrufpunkt
   konsolidieren. Risiko: mittel (berührt alle mutierenden Routen).
5. **PR-5 (Zerlegung):** `service.ts` → 5 Module (D-3) + Notification-Dispatch entkoppeln (D-4).
   Risiko: niedrig-mittel (mechanisch, verhaltensäquivalent, viel Import-Churn).
6. **PR-6 (Meilensteine):** Schwellen-Vereinheitlichung + Coverage jenseits 365 (G-5/S-1). Risiko: niedrig.
7. **PR-7 (separat):** stdio-MCP-Events (E-1). Risiko: mittel.

Jede PR: `yarn lint`/tsc/build/Suite grün, Baseline real gesenkt, Tests für neue Logik.

## C. UI — Positionierung & Styling (KRITISCH DISKUTIEREN, nicht ändern)

Aktueller Stand: `XpBar` (Level-Badge + XP + Fortschrittsbalken) und ein Streak-Chip (`🔥 Xd`) plus
Leaderboard-Link sitzen im **`.sidebar-footer`** (unten links). Die volle Ansicht (XP/Streak/Badges)
liegt auf `/home#achievements`.

Deine Unsicherheit zu „unten links" ist **berechtigt**. Kritikpunkte:

1. **Mobile-Unsichtbarkeit (gewichtigster Punkt).** Die Sidebar ist <768px ein Off-Canvas-Drawer →
   XP/Streak/Leaderboard sind hinter dem Hamburger **versteckt**. Ausgerechnet die Streak — der
   Daily-Return-Habit-Treiber — sieht ein Mobile-Nutzer nie. Für ein Engagement-Feature ist die
   prominenteste Form-Factor blind. Das widerspricht der Mobile-First-Regel des Projekts.
2. **Sehr geringes visuelles Gewicht.** `10px`, `--color-text-tertiary`, gedrängte Footer-Zeile.
   Funktioniert als unaufdringliche Statuszeile — aber als Belohnungs-/Motivationsanzeige zu leise.
3. **Bedeutung nur per `title`-Tooltip** (XP-Bar und Streak). `title` erscheint **nicht** auf Touch →
   Mobile-Nutzer bekommen keine Erklärung, was „🔥 5d" heißt.
4. **Gemischte Concerns in einer Ecke.** Der Footer stapelt Gamification + Leaderboard + (separat) ein
   Storage-Quota-Warn-Badge. Belohnung neben Speicher-Warnung ist ein inhaltlicher Bruch.
5. **Styling-Verstöße gegen die Token-Regel (unabhängig von der Position, klar zu fixen):**
    - `background: rgba(59, 130, 246, 0.12)` und Gradient `#60a5fa` — **hartkodiertes Blau**, folgt
      **nicht** dem neuen Orimora-Theme (Terracotta) noch dem Dark-Mode. Das Level-Badge bleibt blau,
      egal welches Theme.
    - Hex-Fallbacks `#3b82f6`/`#9ca3af`/`#f3f4f6`, `10px`/`6px 12px` ohne Tokens. Projektregel:
      „nur `var(--token)`".
6. **Doppelter Level-up-Toast.** `XpBar` rendert gleichzeitig in Sidebar **und** auf `/leaderboard`
   (zwei Instanzen) → der `$effect`-Level-up-Toast feuert dort **doppelt**. Zudem ist der Toast eine
   client-seitige Dopplung der server-seitigen `level_up`-Notification — dieselbe „Doppel-Signal"-
   Klasse wie bei der Verdrahtung.

**Optionen (zur Diskussion, nicht entschieden):**

- **(i) Beibehalten + härten:** unten links lassen, aber Tokens/Theme/Dark-Mode fixen, Touch-taugliche
  Erklärung statt `title`, Mobile-Sichtbarkeit über einen kleinen Einstieg in der Top-Bar/`/home`.
- **(ii) In die Top-Bar/Header heben:** persistent auf allen Viewports sichtbar (auch mobil), näher an
  der Aufmerksamkeit. Mehr Prominenz, aber Header-Platz ist knapp.
- **(iii) Gamification konsequent auf `/home#achievements` bündeln** und in der Sidebar nur einen
  dezenten Streak-Indikator + Link lassen — klare SoC: Sidebar = Status, /home = Detail.

**Meine Meinung:** Die Styling-Verstöße (Punkt 5) und der Doppel-Toast (6) sind **Bugs** und sollten
unabhängig von der Positions-Frage gefixt werden. Die Positions-Frage selbst ist ein echter
Produkt-Trade-off — meine Tendenz: **(iii) + ein touch-sichtbarer Streak-Indikator, der auf allen
Viewports erreichbar ist** (löst die Mobile-Blindheit), statt die Belohnung in einer Desktop-only-Ecke
zu verstecken.

> **Entscheidung (festgelegt): Positionierung bleibt vorerst offen** (i/ii/iii später). **Nur die
> Styling-Bugs werden unabhängig gefixt:** Token/Theme/Dark-Mode statt hartkodiertem Blau (Punkt 5)
> und der doppelte Level-up-Toast (Punkt 6). Diese Bugfixes ändern Position/Verhalten nicht.

> UI ist ein **separater Track** vom Backend-Refactor (A/B) — andere Risikoklasse, andere Reviewer.

## Reihenfolge-Empfehlung

Backend: PR-1 → PR-2 (beantwortet „korrekt verdrahtet?"), dann PR-3/PR-4 (Korrektheit + Naht), dann
PR-5 (Zerlegung), PR-6 (Meilensteine/S-1), PR-7 (E-1, separat). UI: Styling-Bugfixes (Token/Theme +
Doppel-Toast) unabhängig vorziehbar; Positions-Entscheidung (i/ii/iii) bewusst vertagt.
