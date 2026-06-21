# Design-Doc: Team-Owner-Schutz (geschützter Principal + zentraler Neutralisierungs-Guard)

- **Datum:** 2026-06-21
- **Branch:** `dev`
- **Status:** **Umgesetzt** — implementiert auf `dev` 2026-06-21 (Pakete O1–O6). Verifikation grün:
  svelte-check 0 Errors, oxlint 0, Prettier clean, Architektur-Gates (repo-boundary, layering,
  file-size, migrations) OK, Owner-Tests 10/10 + Regression (users/groups/account-deletion/provision)
  52/52. Recovery-Runbook: `audit/2026-06-21-owner-recovery-runbook.md`. **Offen vor Deploy:**
  Migration `0092` auf Dev/Prod anwenden (run-migrations.mjs); E2E; Review.
- **Auslöser:** Userrückmeldung — „wenn ein neuer Admin angelegt wird, kann der offenbar den alten
  Admin/Gründer entfernen". Am Code verifiziert: zutreffend, es gibt keinen Owner-Schutz.
- **Format:** Finding-IDs `OWN-*` (im Code referenzierbar), konsistent mit `audit/`-Konvention.
- **Verwandt:** WS1 `2026-06-21-secure-email-change-and-smtp-gating-design.md` (Recovery-Override `EC-3`).

---

## 1. Befunde (Ist-Zustand, am Code verifiziert)

| ID    | Befund                                                                                                                                                                                                                                                     | Ort                                                                                                | Schwere |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------- |
| OWN-1 | **Kein Owner-Konzept.** Es gibt keinen geschützten Principal pro Team. `isSystemAdmin` ist nur ein „recovery/backstop flag", nirgends als Owner dokumentiert.                                                                                              | kein `teams.ownerUserId`; nur `users.isSystemAdmin`                                                | HIGH    |
| OWN-2 | **Gründer ist NICHT vor Suspendierung geschützt.** Ein anderer Admin kann den Gründer suspendieren (Session sofort revoked = faktischer Lockout), solange ≥1 weiterer Admin bleibt. Einziger Schutz ist der Last-Admin-Guard (verhindert nur Null-Admins). | `users.suspend/+server.ts:22` (nur Self-Block), `services/users.ts` `teamWouldLoseLastAdmin:47-59` | HIGH    |
| OWN-3 | **Group-Demotion ist eine UX-Falle.** Wird ein `isSystemAdmin`-Owner aus der Admins-Gruppe entfernt, behält er via `can()`-Bypass alle Rechte — sieht „herabgestuft" aus, ist es aber nicht; und ist parallel weiter suspendierbar (OWN-2).                | `policies/index.ts:43-58`, `services/groups.ts updateUserSystemGroup`                              | MEDIUM  |
| OWN-4 | **`isSystemAdmin` ist nicht eindeutig „der Owner".** Die Legacy-Migration setzt es auf ALLE früheren `role='admin'`-User. Mehrere isSystemAdmins pro Team sind möglich → „der Owner" ist daraus nicht ableitbar.                                           | `setup/bootstrapSystemGroups.ts:205` (`markSystemAdmins`)                                          | MEDIUM  |
| OWN-5 | **Neutralisierungs-Checks sind verstreut (DRY-Schwäche).** Self-Schutz + Last-Admin-Guard sind über mehrere Routen/Services dupliziert; ein neuer Pfad (SCIM, künftige Admin-Aktion) kann den Schutz leicht umgehen.                                       | `users.suspend`, `users.updateSystemGroup:57-59`, `users.updateRole:67-69`, `scim/users.ts`        | MEDIUM  |

**Leitprinzip:** Genau **ein** geschützter Owner pro Team, der von niemandem außer per ausdrücklicher
**Eigentumsübertragung** entfernt/entmachtet werden kann. Schutz wird an **einer** Stelle (Service-Guard)
erzwungen, die jeder Neutralisierungspfad durchläuft.

---

## 2. Gesperrte Entscheidungen (Vorschlag — Sign-off offen)

1. **Expliziter `teams.ownerUserId`** als der eine geschützte Principal. Bewusst **getrennt** von
   `isSystemAdmin` (das bleibt orthogonal der Capability-Bypass für Lockout-Recovery). Zwei Concerns,
   zwei Felder — keine Überladung (Separation of Concerns).
2. **Ein zentraler Guard `assertCanNeutralizeMember()`** in der **Service-Schicht**, der die heute
   verstreuten Checks bündelt: Self-Schutz + Last-Admin + **neu** Owner-Schutz. Da SCIM-Deprovisioning
   über `suspendUser` läuft, deckt der Service-Guard UI, API **und** SCIM automatisch ab (DRY).
3. **Eigentumsübertragung in-app = nur der aktuelle Owner** (Step-Up + Audit, atomar, Ziel muss aktiver
   Admin im selben Team sein, `ownerUserId` nie `null`).
4. **Owner-Recovery (verlorener/kompromittierter Owner) NICHT als In-App-Button**, sondern als
   dokumentierter Ops/DB-Runbook-Schritt. Begründung: Gäbe es einen In-App-„anderen Admin macht sich
   zum Owner"-Pfad, wäre der OWN-2-Angriff wieder offen (es existieren legacy-bedingt mehrere
   isSystemAdmins). → Bewusst hohe Hürde. (Offen, §8 Q1.)
5. **„Admin entfernt anderen (Nicht-Owner-)Admin" bleibt erlaubt** (normaler Betrieb; Last-Admin-Guard
   schützt weiter vor Null-Admins). Strengere Policy nur falls ausdrücklich gewünscht (§8 Q2).

---

## 3. Ziel-Datenmodell (`schema/teams.ts`)

Hand-Migration `NNNN_team_owner.sql` + Journal-Eintrag (nie `drizzle-kit generate`).

```ts
ownerUserId: uuid('owner_user_id').references(() => users.id, { onDelete: 'set null' }),
```

- **Provisioning:** `provisionTeamForOwner` setzt `ownerUserId = input.ownerId` zusätzlich zu
  `isSystemAdmin` (`provision-team.ts:67-68`).
- **Backfill bestehender Teams** (in der Migration): `owner_user_id` = der **früheste**
  `is_system_admin`-User des Teams (`created_at ASC LIMIT 1`); fehlt ein solcher, der früheste User des
  Teams. Heuristik in der Migration dokumentieren; mehrdeutige Fälle sind unkritisch (genau ein
  Eintrag wird gewählt) und können per Ops korrigiert werden.
- `onDelete: 'set null'` ist nur ein FK-Backstop; der Anonymisierungs-/Lösch-Pfad des Owners ist über
  den Guard (O3/O4) ohnehin blockiert, solange nicht übertragen wurde.

---

## 4. Zentraler Guard (`services/member-protection.ts` — neu)

```ts
type NeutralizeAction = 'suspend' | 'demote' | 'remove_admin' | 'delete';

// Wirft AccessDeniedError mit strukturiertem Code; sonst void.
export async function assertCanNeutralizeMember(
	db: DbOrTx,
	args: { actorId: string; targetUserId: string; teamId: string; action: NeutralizeAction }
): Promise<void>;
```

Zusammengesetzte Regeln (fail-closed):

- **Owner-Schutz:** Ist `targetUserId === teams.ownerUserId`, wird jede Aktion abgelehnt
  (`OWNER_PROTECTED`) — unabhängig vom Actor. Der einzige Weg, den Owner zu „entmachten", ist die
  Eigentumsübertragung (O3), die `ownerUserId` vorher umsetzt.
- **Last-Admin-Guard:** bestehende Logik (`teamWouldLoseLastAdmin` / `countTeamAdmins`) hier
  zentralisiert.
- **Self-Schutz:** bestehende Self-Suspend/Self-Demote-Blocks hier zentralisiert.

**Einhängepunkte (alle im Service-Layer):**

- `suspendUser` (`services/users.ts`) → deckt `users.suspend` **und** SCIM (`scim/users.ts`) ab.
- `updateUserSystemGroup` (`services/groups.ts`) → Demotion/Remove-Admin (UI + `users.updateSystemGroup`).
- `deleteUserAccount` (`services/users.ts`) → Owner kann sich nicht selbst löschen, ohne vorher zu übertragen.
- (deprecated) `updateUserRole`-Pfad, solange vorhanden.

So bleibt die Transport-Schicht dünn; neue Aufrufer erben den Schutz automatisch.

---

## 5. Eigentumsübertragung (`services/team-ownership.ts` — neu)

```ts
export async function transferTeamOwnership(
	db: DbOrTx,
	args: { actorId: string; teamId: string; newOwnerUserId: string }
): Promise<{ ok: true } | { error: string }>;
```

- Nur wenn `actorId === teams.ownerUserId` (Service-Guard) — Route erzwingt zusätzlich **Step-Up**.
- `newOwnerUserId` muss aktiver (nicht suspendierter) Admin im selben Team sein; sonst Ablehnung.
- Atomar: `ownerUserId` umsetzen; neuen Owner sicherstellen als Admin + `isSystemAdmin`; Audit
  (`team.ownership_transferred`, alter+neuer Owner). `ownerUserId` wird nie `null`.
- Route: `POST /api/team.transferOwnership` (Step-Up via `fetchWithStepUp`, analog WS1-Recovery).

---

## 6. UI

- **Member-Liste** (`settings/members`): Owner-Badge an der Owner-Zeile; Suspend/Demote/Remove-Aktionen
  für den Owner deaktiviert mit Tooltip „Owner kann nicht entfernt werden — erst Eigentum übertragen".
- **Team-Settings** (`settings/team`): „Eigentum übertragen" (nur für den Owner sichtbar) →
  Auswahl eines Admins + Bestätigungsdialog + Step-Up.
- i18n EN+DE; `yarn paraglide:compile`.

---

## 7. Threat-Model (Kurz)

| Angriff                                                | Heute                                                | Nach Umbau                                                        |
| ------------------------------------------------------ | ---------------------------------------------------- | ----------------------------------------------------------------- |
| Neuer/zweiter Admin suspendiert den Gründer            | **Lockout möglich** (OWN-2)                          | Geblockt — Owner ist `OWNER_PROTECTED`                            |
| Neuer Admin stuft Gründer herab                        | UX-Falle (OWN-3), Rechte bleiben, aber suspendierbar | Geblockt — Demotion des Owners abgelehnt                          |
| SCIM/IdP deaktiviert den Owner                         | Suspend via `suspendUser`, **kein** Owner-Check      | Geblockt — gleicher Service-Guard greift                          |
| Owner will Account löschen                             | Sole-owner-Verlust möglich                           | Erst Übertragung erzwungen                                        |
| Böswilliger zweiter isSystemAdmin „übernimmt" Eigentum | n/a                                                  | In-app nicht möglich (Transfer nur durch Owner); Recovery nur Ops |
| Team verliert alle Admins                              | Last-Admin-Guard                                     | Bleibt (im zentralen Guard)                                       |

---

## 8. Entscheidungen (geklärt 2026-06-21)

1. **Owner-Recovery bei verlorenem Owner: nur Ops/DB-Runbook.** Kein In-App-Übernahmepfad — verhindert
   Re-Eskalation durch legacy-mehrfache isSystemAdmins. Recovery-Runbook wird dokumentiert (kurze
   `audit/`-Notiz oder Ops-Doc): direkter `UPDATE teams SET owner_user_id = …` durch Betreiber.
2. **Nur den Owner schützen.** Admins dürfen einander weiter verwalten/herabstufen (Last-Admin-Guard
   bleibt). Keine strengere „kein Admin entfernt Admin"-Policy.
3. **Backfill-Heuristik bestätigt:** frühester `is_system_admin`-User des Teams → sonst frühester User.

---

## 9. Arbeitspakete

- **O0** — dieses Doc + Sign-off.
- **O1** — `teams.ownerUserId` (Schema + Hand-Migration + Backfill); Provisioning setzt Owner.
- **O2** — zentraler `assertCanNeutralizeMember()` (inkl. Konsolidierung Self/Last-Admin).
- **O3** — `transferTeamOwnership` + Route (`POST /api/team.transferOwnership`, Step-Up + Audit).
- **O4** — Guard in alle Neutralisierungs-Services einhängen (`suspendUser`, `updateUserSystemGroup`,
  `deleteUserAccount`, ggf. deprecated `updateUserRole`).
- **O5** — UI: Owner-Badge + deaktivierte Aktionen (members), Transfer-Dialog (team).
- **O6** — Tests (Owner unsuspendierbar/undemotebar/nicht-SCIM-deaktivierbar durch andere; Transfer
  Happy- + Negativpfade; Backfill; Last-Admin bleibt) + Verifikation (typecheck/lint/test/i18n).

**Reihenfolge:** O0 → O1 → O2 → O4 → O3 → O5 → O6.
