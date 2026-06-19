# Repositories — ein Write-Punkt pro Tabelle (M-4)

> Gilt für `src/lib/server/repositories/**`. Entstanden aus dem Reviewer-Befund
> „an verschiedensten Stellen wird direkt in der DB insertet/geupdatet" → Schema-Änderung
> rippelt durch die ganze App. Auflösung: **Repository pro Tabelle/Domäne** als alleiniger
> Write-Punkt, **erzwungen durch ein blockierendes CI-Gate**. Quelle/Verlauf:
> `audit/2026-06-19-umsetzungsplan.md` §9.

## Grundregel

- **Schreibende DB-Zugriffe (`db.insert/update/delete(<tabelle>)`) auf eine bewachte Tabelle
  leben ausschließlich im zugehörigen Repository.** Nicht in Services, nicht in Routen, nicht
  in Jobs. Services/Use-Cases rufen die Repository-Methode auf und reichen `DbOrTx` + `teamId`
  weiter (Transaktions-Naht + Mandantentrennung bleiben erhalten).
- **Reads** sind (noch) nicht gegated — sie dürfen weiterhin im Service stehen. Der Treiber ist
  der Write-seitige Schema-Blast-Radius.

## Bewachte Tabellen (Stand 2026-06-19)

`users` → `userRepository`, `teams` → `teamRepository`, `notifications` →
`notificationRepository`, `apiKeys` → `apiKeyRepository`.
`documentRepository` ist der dokumentierte nächste Schritt (Backlog B-2).

## Methoden-Design (verbindlich)

**Semantisch + generisch — kein anämischer Setter-Wall.** Das ist der Schnitt, der ein
Repository sinnvoll statt zu Boilerplate macht:

- **Semantische Methoden** für invariantentragende oder Bulk-Operationen:
  `attachToTeam` (JIT-Bind nur wenn `teamId IS NULL`), `detachAllFromTeam`, `markSystemAdmins`,
  `create` (leitet Name/Identität ab). Sie kapseln eine Regel, nicht nur ein Feld.
- **Generische Methoden** für den langen Schwanz einfacher Feld-Writes:
  `insert`, `update(db, { id, teamId? }, patch)` (team-scopebar, bumpt `updatedAt` wo die
  Tabelle die Spalte hat), `updateWhere(db, predicate, patch)` (für atomare Single-Use-Token-
  Claims u. ä., A3-L-2), `deleteWhere(db, predicate)`. Sie geben den Drizzle-Builder zurück,
  damit der Aufrufer ein typisiertes `.returning(...)` anhängt.
- **Identität/Normalisierung gehört ins Repository** (z. B. `normalizeEmail` beim
  `users`-Insert, C1). **Domänenregeln** (Last-Admin-Guard, Anonymisierungs-Policy,
  Token-Minting) bleiben im Service — das Repository besitzt nur den Row-Write.

## Eine neue Tabelle bewachen

1. `xRepository.ts` anlegen (Muster: bestehende Repos).
2. Alle bestehenden `db.(insert|update|delete)(x)`-Stellen auf das Repository migrieren.
3. In `scripts/check-repo-boundary.mjs` einen Eintrag zu `TABLE_REPOS` hinzufügen
   (`x: 'src/lib/server/repositories/xRepository.ts'`).
4. `node scripts/check-repo-boundary.mjs` muss grün sein (beweist: Migration vollständig).
   Das Gate ignoriert Reads, Kommentarzeilen und Test-Fixtures.

> **Gate-zuerst-Lehre:** Das Gate erst scharf schalten, **wenn** der Pfad sauber migriert ist —
> dann verhindert es Regression dauerhaft (Learning §6b/§9: „Fundament ≠ Adoption").

## Fehler-Boundary (verwandt)

`mapAppError` (`api-helpers.ts`) ist die **eine** Request-Layer-Fehler-Boundary: Routen
`return fail(mapped.message, mapped.status)`, page/load `error(mapped.status, mapped.message)`.
Es klassifiziert `AppError` nach `kind` und eskaliert Infrastruktur-Fehler an den Error-Tracker
(`fatal` + `subsystem`-Tag, H-1). Es gibt **kein** paralleles `handleAppError` mehr (gelöscht).
Infra-Fehler in catch-Blöcken (DB/Redis/Storage/Queue) **nie still verschlucken** → eskalieren
oder als `InfrastructureError` rethrowen (siehe `observability/CLAUDE.md`).
