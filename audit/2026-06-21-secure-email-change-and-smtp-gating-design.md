# Design-Doc: Sicherer E-Mail-Wechsel (Dual-Confirmation) + SMTP-Gating

- **Datum:** 2026-06-21
- **Branch:** `dev`
- **Status:** **Umgesetzt (WS1)** — Sign-off erteilt 2026-06-21, Pakete A–I implementiert auf `dev`.
  Verifikation grün: svelte-check 0 Errors, oxlint 0, Prettier clean, Architektur-Gates (repo-boundary,
  layering, file-size, migrations) OK, Service-Tests 13/13 + user-export/users 12/12. **Offen vor
  Deploy:** Migration `0091` auf Dev/Prod anwenden (Runner, nicht drizzle-kit); E2E-Happy-Path; Review.
- **Auslöser:** Userrückmeldung — „erst die Bestätigung der alten Adresse darf die Änderung auf die
  neue auslösen, sonst trägt jeder Beliebige seine Adresse ein und der echte Owner bekommt nur eine
  Meldung, dass es zu spät ist." Am Code verifiziert: zutreffend.
- **Format:** Finding-IDs `EC-*` (im Code referenzierbar), konsistent mit `audit/`-Konvention.

---

## 1. Befunde (Ist-Zustand, am Code verifiziert)

| ID   | Befund                                                                                                                                                                                                                                                                                                     | Ort                                                                                                      | Schwere |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------- |
| EC-1 | **Die alte Adresse autorisiert nichts.** Bestätigungslink geht nur an die NEUE Adresse; alte Adresse bekommt erst NACH der Umstellung eine Benachrichtigung. Wer eine eingeloggte Session hat, übernimmt den Account, ohne Zugriff auf das alte Postfach.                                                  | `email-change.ts:23-72`, `users.requestEmailChange/+server.ts:40`, `confirm-email/+page.server.ts:43-51` | HIGH    |
| EC-2 | **Einziges vorgelagertes Gate (Step-Up) ist für Nicht-MFA-User deaktiviert.** Genau die ungeschützte Nutzergruppe ist offen für EC-1.                                                                                                                                                                      | `users.requestEmailChange/+server.ts:19`, `auth/step-up.ts` (MFA-Exempt)                                 | HIGH    |
| EC-3 | **Kein Recovery-Pfad.** Es gibt keinen kontrollierten Weg, eine E-Mail zu setzen, wenn das alte Postfach unzugänglich ist (Self-Service ist der einzige Pfad).                                                                                                                                             | kein Admin-/System-Admin-Override gefunden                                                               | MEDIUM  |
| EC-4 | **Keine UI-Rückmeldung bei fehlender SMTP-Konfiguration.** Default `SMTP_HOST=localhost:1026` (Mailpit). Ohne echtes SMTP wird die Mail still in die Queue gelegt und scheitert; UI meldet „gesendet". Fühlt sich an wie „E-Mail-Wechsel kaputt". Gilt für alle E-Mail-Aktionen (Einladung, Magic-Link …). | `config.ts:121-127`, `queues/index.ts`, kein `isSmtpConfigured()`                                        | MEDIUM  |

**Leitprinzip:** Eine E-Mail-Umstellung darf erst greifen, wenn **beide** beteiligten Postfächer
zugestimmt haben. Die alte Adresse erfährt vom Versuch **zu Beginn**, nicht erst am Ende.

---

## 2. Gesperrte Entscheidungen (Sign-off 2026-06-21)

1. **Dual-Confirmation.** Wechsel greift erst nach Bestätigung der **alten** (Autorisierung) UND der
   **neuen** (Besitz) Adresse. Abschluss-Benachrichtigung an die alte Adresse bleibt.
2. **Recovery jetzt mitbauen** — kontrollierter System-Admin-Override (E-Mail eines Users setzen, mit
   Step-Up + Audit), damit ein unzugängliches Alt-Postfach niemanden dauerhaft aussperrt.
3. **SMTP-Check tief** — server-berechnetes Flag (Ausgrauen im UI) **plus** Admin-Live-Test mit echtem
   `transporter.verify()`.
4. **Gating breit** — wiederverwendbarer Helper; alle E-Mail-abhängigen Aktionen (E-Mail-Wechsel,
   Einladung, Magic-Link …) werden bei fehlendem SMTP konsistent ausgegraut/markiert.
5. Step-Up beim Request **bleibt** erhalten (zusätzliche Schicht, kein Ersatz).

---

## 3. Ziel-Flow

```
Request E-Mail-Wechsel  (Session + Step-Up + Rate-Limit)
   ├── Mail an ALTE Adresse:  "Autorisiere diese Änderung"  + Frühwarnung ("nicht du? → ablehnen/ignorieren")
   └── Mail an NEUE Adresse:  "Bestätige, dass dir dieses Postfach gehört"
            │   (beide Reihenfolgen erlaubt)
            ▼
   Beide bestätigt  →  E-Mail atomar umstellen (Unique-Konflikt-Check)  →  Sessions rotieren
            ▼
   Abschluss-Benachrichtigung an die ALTE Adresse

Abbruch jederzeit: User-Cancel ODER "Ablehnen"-Link aus der Alt-Adress-Mail ODER 24h-Ablauf.
Recovery (Postfach tot):  System-Admin setzt E-Mail direkt  (Step-Up + Audit, umgeht Dual-Confirm bewusst).
```

---

## 4. Ziel-Datenmodell (`schema/users.ts`)

Ersetzt das einzelne Token-Tripel durch zwei getrennte Token + Bestätigungs-Zeitstempel. Hand-Migration
`NNNN_email_change_dual_confirm.sql` + Journal-Eintrag (nie `drizzle-kit generate`).

```ts
pendingEmail: text('pending_email'),                  // bleibt
emailChangeNewToken: text('email_change_new_token'),  // HMAC-Hash, an NEUE Adresse
emailChangeNewConfirmedAt: timestamp(...),            // null = noch offen
emailChangeOldToken: text('email_change_old_token'),  // HMAC-Hash, an ALTE Adresse
emailChangeOldConfirmedAt: timestamp(...),            // null = noch offen
emailChangeTokenExpiresAt: timestamp(...),            // bleibt, gemeinsam (24h)
// entfällt: emailChangeToken (Single-Token) — Migration leert offene Requests
```

- Zwei Secrets sind nicht nötig; `config.emailChangeSecret` (HMAC) deckt beide Tokens ab, da sie sich
  über die getrennte Spalte unterscheiden. Tokens bleiben **gehasht at rest**, single-use, timing-safe.
- Migration: offene In-Flight-Requests (`pending_email IS NOT NULL`) werden geleert (sauberer Schnitt,
  betrifft nur unbestätigte Wechsel).

---

## 5. Service-Layer (`services/email-change.ts`)

- `requestEmailChange(db, userId, newEmail)` → erzeugt **zwei** Klartext-Tokens (alt/neu), speichert
  beide Hashes + `pendingEmail` + Expiry, gibt `{ oldToken, newToken }` zurück. Bestehende Checks
  bleiben: Ziel-Adresse nicht vergeben, Domain-Allow-List (SSO).
- `confirmEmailChange(db, token)` → hasht Token, matcht **alte oder neue** Spalte (Token erkennt sich
  selbst), setzt das jeweilige `…ConfirmedAt`. Wenn die andere Seite bereits bestätigt ist → atomarer
  `updateWhere`-Claim (wie heute, `email-change.ts:171`): E-Mail setzen, alle Felder leeren,
  Unique-Konflikt erneut prüfen. Rückgabe-Status:
  `{ status: 'awaiting_old' | 'awaiting_new' | 'completed', … }` bzw. `{ error }`.
- `cancelEmailChange(db, userId)` bleibt (leert jetzt alle vier neuen Felder).
- **Neu** `adminSetUserEmail(db, actor, targetUserId, newEmail)` (Recovery): nur `isSystemAdmin`,
  setzt E-Mail direkt ohne Dual-Confirm, leert Pending-Felder, gibt Alt-Adresse für Notice zurück.
  Service-seitige Autorisierung (`assertResourceAccess`/`isSystemAdmin`), nicht im Handler.

Schreibzugriffe weiterhin ausschließlich über `userRepository` (Repo-Boundary-Gate).

---

## 6. Routes / UI

- `api/users.requestEmailChange` — versendet **zwei** Mails (alt = Autorisierung+Frühwarnung,
  neu = Verifizierung). Eigener Rate-Limit-Bucket (Schutz des Alt-Postfachs vor Spam). Audit-Event
  `account.email_change_requested` bleibt.
- **Ein** Confirm-Endpoint (`settings/profile/confirm-email?token=…`) — Token identifiziert sich selbst;
  Page zeigt „eine Bestätigung steht noch aus" oder „abgeschlossen". Bei `completed`: Sessions rotieren
  (Privilege-/Identitätswechsel) + Abschluss-Notice an Alt-Adresse + Audit `account.email_changed`.
- **Ablehnen-Link** in der Alt-Adress-Mail → ruft Cancel (kein Login nötig, Token-basiert) → Audit.
- `settings/profile/+page.svelte` — Pending-State zeigt **zwei** Status („Alt bestätigt ✓ / Neu offen …").
- **Recovery-UI** in der Member-/Admin-Verwaltung: System-Admin-Aktion „E-Mail setzen" mit Step-Up,
  Bestätigungsdialog, Audit. Sichtbar nur für `isSystemAdmin`.

---

## 7. SMTP-Gating (EC-4)

- `config.ts`: `isSmtpConfigured()` (Heuristik: `SMTP_HOST` gesetzt **und** nicht Dev-Platzhalter
  `localhost:1026`). Reine Config-Prüfung, keine I/O.
- `email/index.ts`: `verifySmtpConnection()` → `transporter.verify()` (echter Connect, für Admin-Test).
- **Client-Flag:** Server liefert `smtpConfigured` im `load`-Data (der Browser kann das Secret nicht
  selbst kennen — „clientseitig" heißt hier: server-berechnetes Flag im UI auswerten).
- **Breit ausgrauen:** kleiner UI-Helfer/Banner; E-Mail-Wechsel, Einladung, Magic-Link-Settings etc.
  deaktivieren Button + zeigen Hinweis „E-Mail-Versand nicht konfiguriert" bei `smtpConfigured=false`.
- **Admin-Live-Test:** Button in den (System-)Admin-Settings → `verifySmtpConnection()` → grün/rot mit
  Fehlertext. Rate-limitiert.

---

## 8. Threat-Model (Kurz)

| Angriff                                                              | Heute                                  | Nach Umbau                                                                     |
| -------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------ |
| Geliehene/gekaperte Session, Nicht-MFA-User trägt eigene Adresse ein | **Übernahme möglich** (EC-1/EC-2)      | Scheitert — Alt-Adresse muss autorisieren; Angreifer hat keinen Zugriff darauf |
| Tippfehler / fremde fehlerhafte Adresse                              | Wird übernommen, User ausgesperrt      | Neu-Verifizierung scheitert → kein Wechsel                                     |
| Alt-Postfach unzugänglich (legit)                                    | Self-Service, aber auch Angriffsfläche | Dual-Confirm blockt; **kontrollierter** System-Admin-Override löst legit Fälle |
| Token-Leak (ein Link)                                                | Single-Token = ganzer Wechsel          | Ein Token bestätigt nur **eine** Seite; beide nötig                            |
| Spam aufs Alt-Postfach                                               | n/a                                    | Eigener Rate-Limit-Bucket                                                      |

Beibehaltene Härtung: HMAC-Hash at rest, single-use, timing-safe, 24h-TTL, atomarer Claim, Audit-Paar
Request→Confirm, Session-Rotation bei Identitätswechsel.

---

## 9. Arbeitspakete

- **A. Schema + Migration** — neue Spalten, Hand-SQL + Journal, In-Flight-Requests leeren.
- **B. Service** — `requestEmailChange` (2 Token), `confirmEmailChange` (Self-ID + Both-Confirmed-Apply),
  `cancelEmailChange`, **neu** `adminSetUserEmail`.
- **C. Routes** — Request (2 Mails + Rate-Limit), Confirm (Self-ID + Rotation + Notice), Ablehnen-Link,
  Recovery-Action.
- **D. Mail-Templates + i18n** — „Autorisieren" (alt), „Verifizieren" (neu); EN+DE; `yarn paraglide:compile`.
- **E. Profile-UI** — Zwei-Status-Pending; SMTP-Gate.
- **F. SMTP** — `isSmtpConfigured()`, `verifySmtpConnection()`, Client-Flag, breites Gating, Admin-Test.
- **G. Recovery-UI** — System-Admin „E-Mail setzen" (Step-Up + Audit).
- **H. Tests** — Service-Unit (nur-alt / nur-neu / beide / Replay / Expiry / Konflikt / falscher Token /
  Recovery-Override), Route-Integration, ein E2E Happy-Path. Coverage `$lib/server/` ≥80 %.
- **I. Verifikation** — typecheck/lint/test, svelte-check, i18n-Check.

**Reihenfolge:** A → B → C/D → E/F → G → H. Migration als sauberer Schnitt (Expand-Contract nicht
nötig, da offene Requests geleert werden).

## 10. Offene Detailfragen (nicht blockierend für den Bau)

1. Ablehnen-Link: nur Cancel, oder zusätzlich temporärer Soft-Lock des Accounts (Verdacht auf
   Kompromittierung)? — Vorschlag: vorerst nur Cancel + Audit, Soft-Lock später.
2. Recovery: Audit-Notice auch an die **neue** und **alte** Adresse beim Admin-Override? — Vorschlag: ja,
   an beide.
