# Passkeys nach einem Domainwechsel — Design & Threat Model

**Datum:** 2026-12-14 · **Status:** freigegeben am 2026-12-14, umgesetzt · **Größe:** M · **Modell-Triage:** Opus (Auth)

## Problem (PK-H-1, HIGH für Self-Hoster)

Ein Passkey ist kryptografisch an die RP-ID gebunden, also an den Hostnamen aus `APP_URL`
(`services/webauthn.ts` `getRpId()`). Wechselt eine Instanz die Domain, sind alle bestehenden
Passkeys dort unbenutzbar. Die App weiß das nicht:

- `getStepUpFactors()` zählt jede Zeile in `webauthn_credentials` als vorhandenen Faktor.
- Hinzufügen **und** Entfernen eines Passkeys verlangen Step-up (A3-M-6).
- Wer nur Passkeys hat (kein TOTP), kann den Step-up nie erfüllen: kein neuer Passkey, kein
  Entfernen des alten. Ausweg heute nur per SQL.

Aufgetreten am 2026-12-14 beim Umzug der Instanz auf eine neue Domain.

## Entscheidung

Jeder Passkey merkt sich die RP-ID, für die er registriert wurde. Nur Passkeys der **aktuellen**
RP-ID gelten als Faktor.

1. **Schema:** `webauthn_credentials.rp_id text` (nullable), Migration ohne Datenänderung.
2. **Registrierung:** `verifyAndSavePasskey` schreibt `rp_id = getRpId()`.
3. **Altbestand (`rp_id IS NULL`):** wird bei der ersten erfolgreichen Anmeldung oder beim ersten
   erfolgreichen Step-up mit diesem Passkey auf die aktuelle RP-ID gesetzt (die Assertion beweist
   die Bindung). Kein Raten per Backfill.
4. **„Nutzbar" = `rp_id = aktuelle RP-ID` oder `rp_id IS NULL`.** Eine einzige Funktion
   `usablePasskeyPredicate()` in `services/webauthn.ts`; alle Leser nutzen sie:
    - `getStepUpFactors` (Step-up-Gate),
    - `generatePasskeyAuthenticationOptions` (`allowCredentials`),
    - `generatePasskeyRegistrationOptions` (`excludeCredentials`),
    - `getting-started.ts` (Schritt „Passkey eingerichtet").
5. **Fremde Passkeys** (`rp_id` gesetzt und ≠ aktuell) bleiben in der Liste sichtbar, markiert
   als „für `<host>` registriert, hier nicht nutzbar", und lassen sich entfernen. Das Entfernen
   bleibt Step-up-pflichtig, sobald der Nutzer einen nutzbaren Faktor hat.
6. **Altbestand nach einem Umzug (`NULL`, aber faktisch fremd):** lässt sich nicht automatisch
   erkennen. Dafür ein Betreiber-Kommando `node scripts/passkeys-mark-foreign.mjs --rp-id <alter-host>`,
   das alle `NULL`-Zeilen auf den alten Host stempelt. Dokumentiert im Security-Guide unter
   „Nach einem Domainwechsel".
7. **Export/Löschung:** `user-export.ts` nimmt `rp_id` auf; Löschpfade bleiben unverändert.

## Threat Model

| #   | Bedrohung                                                                                                                     | Bewertung                                                                                                                                                                                                         |
| --- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Angreifer mit gekaperter Session will einen eigenen Passkey einschleusen, indem er vorhandene Passkeys „fremd" macht.         | Nicht möglich: `rp_id` wird nur serverseitig aus `APP_URL` geschrieben, kein Client-Einfluss. `APP_URL` ändern kann nur der Betreiber.                                                                            |
| T2  | Nach einem Domainwechsel hat ein Passkey-only-Nutzer keinen nutzbaren Faktor → Soft-Gate lässt Einschreibung ohne Step-up zu. | Akzeptiert: identisch zur bestehenden Policy für Magic-Link-only-Nutzer (`step-up.ts`, „Soft gate"). Unter Enforce-MFA greift weiter `block`.                                                                     |
| T3  | Das Betreiber-Kommando stempelt zu viel und entwertet gültige Passkeys.                                                       | Wirkt nur auf `NULL`-Zeilen, verlangt den Host explizit, gibt die Anzahl aus, ändert ohne `--apply` nichts und lehnt den aktuellen Host ab. Schaden wäre Verfügbarkeit, nicht Vertraulichkeit; Magic Link bleibt. |
| T4  | `NULL`-Altbestand wird fälschlich als nutzbar gezählt (Zustand von heute).                                                    | Kein Rückschritt gegenüber heute; heilt sich durch Schritt 3 oder wird durch Schritt 6 bereinigt.                                                                                                                 |
| T5  | Nutzer-Enumeration über veränderte `allowCredentials`.                                                                        | Decoy-Logik (A3-M-9) bleibt: keine nutzbaren Passkeys → Decoy wie bisher.                                                                                                                                         |

## Nicht Teil dieser Änderung

- Step-up per E-Mail-Bestätigung als allgemeiner Ersatzfaktor.
- Mehrere gleichzeitige RP-IDs (Related Origin Requests).

## Tests

Unit: Prädikat (aktuell / `NULL` / fremd), `getStepUpFactors` mit fremdem Passkey → kein Faktor,
Stempeln bei erfolgreicher Assertion, `allowCredentials`/`excludeCredentials` ohne fremde.
Integration: Registrierung trotz fremdem Passkey; Entfernen eines fremden Passkeys.
Script: Dry-run, Stempeln nur von `NULL`-Zeilen.
