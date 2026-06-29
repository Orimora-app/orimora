# Gamification-UI — Platzierungs-Ideenfindung

- **Datum:** 2026-06-29
- **Status:** ✅ **Umgesetzt — A (Topbar-Pill, cross-viewport).** `StreakPill` in der Topbar
  (`🔥Streak · Lv`, alle Viewports, Tap → `/home#achievements`); Sidebar-`XpBar` **und** Streak-Chip
  entfernt (Topbar ist die einzige persistente Anzeige), Leaderboard-Link bleibt Sidebar-Nav. Der
  Level-up-Toast lebt jetzt im Pill; `XpBar` ist reine Anzeige (nur noch `/leaderboard`).
- **Grundlage:** UI-Abschnitt in `audit/2026-06-29-gamification-events-notifications-audit.md` + der
  Refactor-Plan (§C).

## Kernproblem (Wiederholung)

Heute: `XpBar` (Level + XP-Balken) + Streak-Chip (`🔥 Xd`) + Leaderboard-Link im **Sidebar-Footer**
(unten links). Die volle Ansicht (XP/Streak/Badges) liegt auf `/home#achievements`.

- **Mobile unsichtbar** (wichtigster Punkt): Sidebar ist <768px ein Off-Canvas-Drawer → Streak/XP
  hinter dem Hamburger versteckt. Der Habit-Treiber (Streak) sieht ein Mobile-Nutzer nie.
- Geringes visuelles Gewicht; Bedeutung nur per `title`-Tooltip (nicht auf Touch).
- Gemischte Concerns im Footer (Belohnung neben Storage-Warnung).

**Relevant für die Ideen:** Die App-Shell hat eine `<header class="topbar">` mit `topbar-left`
(Hamburger + Breadcrumb), `topbar-search` und `topbar-right` (Account-Menü) — **auf allen
Viewports sichtbar**. Das ist die natürliche Andockstelle für einen cross-viewport-Indikator.

---

## Ideen

### A — Topbar-Streak/XP-Pill (cross-viewport) · empfohlen

Ein kompaktes Pill in `topbar-right`, links neben dem Account-Menü, auf **allen** Viewports.
Tap/Klick → `/home#achievements`.

```
┌───────────────────────────────────────────────────────────────┐
│ ☰  Team / Doc-Titel        [ 🔍 Suche ]      🔥12 · Lv4   (👤) │
└───────────────────────────────────────────────────────────────┘
                                                ^^^^^^^^^^
                                         persistent, auch mobil
```

- **Pro:** maximale Sichtbarkeit inkl. mobil; Streak als täglicher Habit-Cue immer präsent; eine
  Quelle der Wahrheit; klare Tap-Affordance (kein title-Tooltip nötig).
- **Con:** Topbar-Platz ist knapp; auf 375px muss das Pill schrumpfen (nur `🔥12` + Level-Punkt,
  Label per Tap/Sheet). Suche müsste ggf. zur Lupe kollabieren.
- **Sidebar:** XpBar dort optional als Desktop-Detail behalten **oder** entfernen (dann ist die
  Topbar die einzige persistente Anzeige — sauberer).

### B — Badge am Account-Avatar + Detail im Menü

Streak/Level als kleiner Badge am Avatar (`topbar-right`); volle Aufschlüsselung im Account-Dropdown.

```
        (👤④)   ← Level-Ring/Badge am Avatar
   ┌───────────────┐
   │ 🔥 12-Tage-Streak │
   │ Level 4 · 1.240 XP │
   │ 8 Badges        │
   │ ───────────────── │
   │ Profil / Logout │
   └───────────────┘
```

- **Pro:** keine zusätzliche Topbar-Fläche; nutzt vorhandenes Element; cross-viewport.
- **Con:** weniger prominent (Streak im Menü versteckt → schwächerer Habit-Cue); Avatar-Badge ist
  klein.

### C — Sidebar behalten + Mobile-Topbar-Chip

Desktop unverändert (Sidebar-Footer); auf Mobile zusätzlich ein Streak-Chip in der Topbar.

- **Pro:** minimaler Eingriff am Desktop; behebt gezielt die Mobile-Lücke.
- **Con:** zwei Render-Pfade/zwei Wahrheiten für dieselbe Info; Wartungslast; Desktop bleibt in der
  „leisen Ecke".

### D — Auf /home bündeln + minimaler cross-viewport Streak-Indikator

Die reiche Anzeige (XP/Level/Badges) lebt nur auf `/home#achievements`; in der persistenten Chrome
bleibt nur ein **kleiner Streak-Indikator** (Topbar, alle Viewports). Sidebar-XpBar entfällt.

```
Topbar:  … 🔥12 (👤)        /home: ┌ Achievements ───────────┐
         ^ nur Streak               │ Lv4 · 1.240 XP  [▓▓▓░░] │
         (Detail auf /home)         │ 🔥 12 Tage  · 8 Badges  │
                                    │ [Badge][Badge][Badge]…  │
                                    └─────────────────────────┘
```

- **Pro:** klarste SoC (Chrome = Status-Cue, /home = Detail); fokussiert die persistente Anzeige auf
  den Habit-Treiber (Streak); wenig Topbar-Platz.
- **Con:** XP-Bar verlässt die persistente Chrome (weniger „ambient" XP-Feedback) → manche mögen den
  ständigen XP-Fortschritt.

---

## Bewertung

| Idee                      | Mobile sichtbar | Habit-Cue (Streak) | Platzbedarf Topbar | Aufwand | SoC             |
| ------------------------- | --------------- | ------------------ | ------------------ | ------- | --------------- |
| **A** Topbar-Pill         | ✅              | stark              | mittel             | mittel  | gut             |
| **B** Avatar-Badge        | ✅              | schwach            | minimal            | gering  | gut             |
| **C** Sidebar+Mobile-Chip | ✅ (mobil)      | mittel             | gering             | mittel  | mäßig (2 Pfade) |
| **D** /home + Streak-Cue  | ✅              | stark              | gering             | mittel  | sehr gut        |

**Meine Empfehlung:** **A** oder **D** — beide lösen die Mobile-Blindheit über die Topbar und halten
den Streak (den eigentlichen Habit-Treiber) präsent. **A**, wenn ihr das ambient XP-Feedback in der
Chrome behalten wollt; **D**, wenn ihr die Chrome minimal und die SoC am klarsten haben wollt
(Detail strikt auf /home). **B** ist die platzsparendste, aber schwächt den Streak-Cue. **C** würde
ich vermeiden (zwei Wahrheiten für dieselbe Info).

Mobile-First-Pflicht in jedem Fall: auf 375px Touch-Target ≥44px, Bedeutung ohne `title` (Tap →
Sheet/`/home`), kein horizontaler Scroll in der Topbar.

> **Gewählt: A (Topbar-Pill, cross-viewport).** Umsetzung als eigener PR auf Signal — inkl.
> Mobile-First (375px: Pill → `🔥N`, Bedeutung per Tap-Sheet statt `title`, Touch-Target ≥44px,
> kein Topbar-Overflow) und der Sidebar-`XpBar`-Unterentscheidung (behalten vs. entfernen).
