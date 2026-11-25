# Anmeldung über fremde Anbieter: stabile Identität, Entra über OIDC, Kontoanlage per SSO

Stand: 2026-11-25. Status: **freigegeben am 2026-11-25 (alle fünf Entscheidungen wie vorgeschlagen) und umgesetzt.** Bezug:
internes Backlog vom 2026-11-25, Abschnitt 2, Befunde S1 bis S8.

Entstanden in `internal/`, solange die beschriebenen Lücken offen waren. Was tatsächlich gebaut
wurde und wo es vom Entwurf abweicht, steht in Abschnitt 10.

Geprüft: Code auf `dev` (`ccc3e3b`), `arctic` 3.7.0 in `node_modules`, Microsoft Learn und Google
Identity (Zitate in Abschnitt 2). Nicht geprüft: ein echter Login gegen Entra, es gibt kein Konto
dafür.

## 1. Problem

Jeder Anmeldeweg über einen fremden Anbieter endet heute in `findOrCreateUser(email)`. Die
E-Mail aus dem Token ist der einzige Schlüssel zum Konto. Daraus folgen S1 bis S3: Wer einen
Anbieter dazu bringt, eine fremde Adresse zu behaupten, ist als dieser Nutzer angemeldet.

| Weg             | Datei                               | Was geprüft wird                 | Was fehlt                                               |
| --------------- | ----------------------------------- | -------------------------------- | ------------------------------------------------------- |
| Microsoft       | `routes/auth/microsoft/callback`    | `aud`                            | `tid`, `iss`, `sub`; Rückfall auf Graph `mail`          |
| Google          | `routes/auth/google/callback`       | `aud`, `iss`                     | `email_verified`, `sub`; Rückfall auf Userinfo          |
| OIDC (env/Team) | `routes/auth/oidc/callback`         | `aud`, `iss`, Domainliste (Team) | `email_verified`, `sub`, `nonce`; Rückfall auf Userinfo |
| SAML (Team)     | `routes/auth/saml/acs`              | Signatur, Domainliste            | stabile Kennung                                         |
| alle            | `services/auth/provisionSsoUser.ts` | Team-Bindung, Fremdteam-Sperre   | Kontoanlage bei geschlossener Registrierung, Gruppe     |

`arctic` baut nur die URLs und tauscht den Code. `decodeIdToken` dekodiert ohne Prüfung. Alle
Claim-Prüfungen liegen bei Orimora.

## 2. Was die Hersteller verlangen

- Microsoft zur E-Mail: „This value isn't guaranteed to be correct and is mutable over time.
  Never use it for authorization or to save data for a user." (ID token claims reference)
- Microsoft zum Risiko: „If your application uses the email claim for authorization or primary
  user identification purposes, it's subject to account and privilege escalation attacks", auch
  für Multi-Tenant-Apps „through modification of their mail attribute".
  (applications-authenticationbehaviors)
- Microsofts Schutz: Der `email`-Claim wird bei unverifizierter Domain standardmäßig entfernt.
  Genau dann greift Orimora auf Graph `mail` zurück. Laut Update-User-API ist `mail` änderbar,
  ohne Bindung an eine verifizierte Domain; nur `userPrincipalName` ist daran gebunden.
- Microsoft zur Kennung: „use `sub` or `oid` alone"; `sub` ist je Anwendung verschieden und
  unveränderlich. Zum Mandanten: „Always check that the `tid` in a token matches", `iss` muss
  `https://login.microsoftonline.com/{tid}/v2.0` sein.
- Google: „Don't use the `email` field as a unique identifier for a user. Always use the `sub`
  field." `email_verified` wird mit dem Scope `email` geliefert.

Nicht belegt: welche Fälle Microsoft als „Domain verifiziert" zählt (die Migrationsseite war
nicht abrufbar). Das Design hängt nicht davon ab, weil es der E-Mail von Entra nur noch unter
einem fest eingetragenen Mandanten traut.

## 3. Ziel und Invarianten

| Nr. | Invariante                                                                                                                                                                     | Befund     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| I1  | Ein Konto, das einmal mit (Aussteller, `sub`) verknüpft ist, wird über diesen Weg nur noch durch genau dieses Paar geöffnet. Die E-Mail im Token spielt dann keine Rolle mehr. | S3         |
| I2  | Die E-Mail dient nur zur **ersten** Verknüpfung, und nur, wenn der Anbieter sie als verifiziert ausweist oder der Betreiber ihm ausdrücklich vertraut.                         | S3         |
| I3  | Ein Token, dessen `iss`, `aud`, `nonce` oder `sub` nicht stimmt, führt zur Ablehnung. Es gibt keinen zweiten Weg zur Identität.                                                | S1, S2, S7 |
| I4  | Der Aussteller ist immer genau einer und steht in der Konfiguration. Sammel-Endpunkte (`common`, `organizations`, `consumers`) sind nicht einstellbar.                         | S1         |
| I5  | Hat ein Nutzer TOTP eingerichtet, entsteht ohne TOTP keine Sitzung, außer der Anbieter hat selbst einen zweiten Faktor bestätigt oder es war ein Passkey.                      | S4         |
| I6  | Ein Konto entsteht nie ohne Gruppe, wenn es einem Team zugeordnet wird.                                                                                                        | S6         |

## 4. Lösung

### 4.1 Microsoft-Route entfällt, Entra läuft über OIDC

Empfehlung: entfernen, nicht reparieren.

- Ein reparierter Microsoft-Weg wäre Code, den niemand im Projekt je gegen Entra laufen lassen
  kann. Für einen Anmeldeweg ist das nicht vertretbar.
- Das generische OIDC deckt Entra vollständig ab: Aussteller
  `https://login.microsoftonline.com/<Tenant-ID>/v2.0`, Discovery liefert die Endpunkte. Der
  Aussteller ist damit genau ein Mandant, I4 gilt ohne Sondercode.
- Ein Codepfad weniger, der dieselben Prüfungen nachbauen müsste.
- Es gibt keine bestehenden Konfigurationen; der Wegfall bricht niemanden.

Entfällt: `routes/auth/microsoft/**`, `MICROSOFT_*` in `config.ts`, `.env.example`,
`docker-compose.yaml`, Knopf und Texte auf der Login-Seite, die Cookie-Namen in
`oauth-helpers.ts`. Die Doku bekommt statt der Microsoft-Zeilen einen Abschnitt „Entra ID über
OIDC" mit dem Hinweis, dass nur eine konkrete Tenant-ID funktioniert.

Schutz gegen Fehlkonfiguration: Ein OIDC-Aussteller (env und Team-Provider), dessen Pfad mit
`/common`, `/organizations` oder `/consumers` beginnt und dessen Host `login.microsoftonline.com`
ist, wird beim Speichern bzw. beim Start abgelehnt.

### 4.2 OIDC härten

- Das ID-Token ist Pflicht. Fehlt es oder stimmen `iss`/`aud` nicht, wird abgelehnt. Der
  Userinfo-Rückfall bleibt nur für den Fall, dass ein gültiges ID-Token keinen `email`-Claim
  trägt; dann muss `sub` aus Userinfo gleich `sub` aus dem Token sein (OIDC Core 5.3.2).
- `sub` ist Pflicht.
- `nonce`: zufällig je Anfrage, im PKCE-Cookie abgelegt, im Token verglichen. Gilt auch für
  Google.
- Signaturprüfung bleibt aus: Das Token kommt per TLS direkt vom Token-Endpunkt (OIDC Core
  3.1.3.7 erlaubt das für den Code-Flow).
- Die Prüfungen ziehen aus den zwei Routen in ein Modul `auth/oidc-claims.ts` (reine Funktionen,
  mit konstruierten Tokens testbar). Google und OIDC benutzen dasselbe Modul.

### 4.3 Stabile Kennung: Tabelle `user_identities`

```
user_identities
  id            uuid pk
  user_id       uuid not null  -> users.id  on delete cascade
  issuer_key    text not null  -- 'google' | 'oidc-env:<issuer>' | 'idp:<provider-uuid>'
  subject       text not null  -- sub (OIDC/Google) bzw. NameID (SAML)
  email_at_link text not null  -- Adresse zum Zeitpunkt der Verknüpfung, nur zur Nachvollziehbarkeit
  created_at, last_login_at
  unique (issuer_key, subject)
  unique (issuer_key, user_id)
```

Ablauf in einer neuen Funktion `resolveExternalLogin` (ersetzt den direkten Aufruf von
`findOrCreateUser` in Google, OIDC und SAML):

1. Zeile zu (Aussteller, `subject`) vorhanden: dieser Nutzer. Die E-Mail im Token wird nicht
   ausgewertet und das Konto nicht umgeschrieben.
2. Sonst, und nur wenn die E-Mail vertrauenswürdig ist (4.4): Konto mit dieser Adresse suchen.
    - Gefunden, und es hat für diesen Aussteller noch keine Zeile: verknüpfen.
    - Gefunden, und es hat für diesen Aussteller schon eine Zeile mit anderem `subject`:
      ablehnen (`identity_mismatch`). Das ist der Fall „Adresse beim Anbieter neu vergeben".
      Ein Admin kann die Verknüpfung lösen.
    - Nicht gefunden: Kontoanlage nach 4.5, dann verknüpfen.
3. E-Mail nicht vertrauenswürdig: ablehnen (`oauth_email_unverified`).

Schreibzugriffe laufen über ein neues `userIdentityRepository`. Die Tabelle kommt in den
Löschpfad (`services/account-deletion.ts`, über die Kaskade) und in den Datenexport. `subject`
ist ein Pseudonym des Anbieters und wird nicht geloggt.

SAML: `subject` ist die NameID. Orimora fordert heute das Format `emailAddress` an, die NameID
ist dann die Adresse selbst. Das ist so stabil, wie der Anbieter es zusagt; mit dem Format
`persistent` wird es eine echte unveränderliche Kennung. Die Doku empfiehlt `persistent`.

### 4.4 Wann eine E-Mail zur Verknüpfung taugt

| Weg         | Bedingung                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------- |
| Google      | `email_verified === true`                                                                                               |
| OIDC (env)  | `email_verified !== false`. Viele Anbieter (auch Entra) senden den Claim nicht; der Betreiber hat den Anbieter gewählt. |
| OIDC (Team) | wie env, zusätzlich muss die Domain auf der Domainliste stehen                                                          |
| SAML (Team) | signierte Assertion, Domain auf der Domainliste                                                                         |

Für Team-Provider wird die Domainliste Pflicht (Provider oder Team); ein Provider ohne wirksame
Liste lässt sich nicht aktivieren. Heute lässt eine leere Liste jede Domain zu.

### 4.5 Kontoanlage beim ersten SSO-Login

- Neue Spalten in `identity_providers`: `auto_provision boolean not null default false`,
  `default_group text not null default 'Viewers'` (einer der System-Gruppennamen).
- Ist `auto_provision` an, legt der erste Login über diesen Provider das Konto an, auch bei
  `ALLOW_REGISTRATION=false`. Die Anlage läuft über `createTeamAccount` (damit gilt die
  Erstkonto-Regel weiter) und schreibt in derselben Transaktion die Gruppenmitgliedschaft (I6).
- Ist es aus, gilt für diesen Provider: nur bestehende oder eingeladene Konten.
- Google und env-OIDC bleiben an `ALLOW_REGISTRATION` gebunden.
- Bestehende Konten, die über SSO erstmals einem Team zugeordnet werden (`attachToTeam`),
  bekommen ebenfalls die Standardgruppe.
- Oberfläche: Schalter und Gruppenauswahl im Provider-Formular unter Einstellungen, EN und DE.

### 4.6 TOTP (bereits in Arbeit, braucht keine Freigabe)

Google-Login und „Einladung annehmen" setzen wie der Magic Link das Pending-Cookie und leiten
nach `/verify/totp`, wenn TOTP eingerichtet ist. Team-SSO fragt TOTP nur ab, wenn der Anbieter
keinen zweiten Faktor bestätigt hat (`sso_no_mfa`). Passkey bleibt ausgenommen.

## 5. Bedrohungsmodell

| Nr. | Angreifer                                     | Angriff                                                               | Heute                | Nach der Änderung                                                            |
| --- | --------------------------------------------- | --------------------------------------------------------------------- | -------------------- | ---------------------------------------------------------------------------- |
| T1  | Admin eines fremden Entra-Mandanten           | setzt `mail` auf die Adresse des Opfers, meldet sich über `common` an | Kontoübernahme       | kein Sammel-Endpunkt einstellbar (I4), `iss` muss der eine Mandant sein (I3) |
| T2  | Nutzer mit unverifizierter Google-Adresse     | Google-Konto auf fremde Adresse, Anmeldung                            | Kontoübernahme       | `email_verified` Pflicht (I2)                                                |
| T3  | Jemand, dem eine Adresse neu zugeteilt wurde  | meldet sich beim Anbieter mit der wiederverwendeten Adresse an        | Kontoübernahme       | anderes `sub` für denselben Aussteller: abgelehnt (I1)                       |
| T4  | Team-Admin auf einer Mehr-Team-Instanz        | eigener Anbieter behauptet die Adresse eines teamlosen Kontos         | Konto wird gebunden  | Domainliste Pflicht; bleibt möglich für Adressen der eigenen Domain (R1)     |
| T5  | Angreifer mit Zugriff aufs Postfach           | Google-Login oder offene Einladung statt Magic Link                   | TOTP umgangen        | TOTP-Abfrage (I5)                                                            |
| T6  | Angreifer mit abgefangenem Autorisierungscode | spielt den Code in eine eigene Sitzung ein                            | PKCE schützt         | zusätzlich `nonce`                                                           |
| T7  | Kompromittierter Anbieter                     | behauptet beliebige `sub` und Adressen                                | volle Übernahme      | unverändert; wer dem Anbieter vertraut, vertraut ihm ganz (R2)               |
| T8  | Betreiber trägt falschen Aussteller ein       | Multi-Tenant-Aussteller im generischen OIDC                           | wie T1 über Userinfo | Ablehnung statt Rückfall (4.2), Sperre der Entra-Sammelpfade (4.1)           |

## 6. Restrisiken

- R1: Ein Team-Admin kann über den eigenen Anbieter Konten der eigenen Domain an sein Team
  binden, auch wenn sie vorher teamlos waren. Das ist der Zweck von Team-SSO.
- R2: Einem eingetragenen Anbieter wird vollständig vertraut.
- R3: Bei env-OIDC ohne `email_verified`-Claim entscheidet allein die Wahl des Anbieters durch
  den Betreiber. In der Doku als Voraussetzung genannt.
- R4: Entra über OIDC ist nur dokumentiert und mit konstruierten Tokens getestet, nicht gegen
  einen echten Mandanten. In der Doku so gekennzeichnet, bis jemand es bestätigt.

## 7. Testplan

Unit (konstruierte Tokens gegen `auth/oidc-claims.ts`): falscher `iss`, falscher `aud`, fehlendes
`sub`, falscher `nonce`, `email_verified` false und fehlend, Userinfo mit anderem `sub`.

Integration (Datenbank mit Rollback, `resolveExternalLogin`): erste Verknüpfung; zweiter Login
mit geänderter E-Mail öffnet dasselbe Konto; anderes `sub` mit derselben E-Mail wird abgelehnt;
unverifizierte E-Mail wird abgelehnt; Anlage mit `auto_provision` bei geschlossener
Registrierung inklusive Gruppe; ohne `auto_provision` keine Anlage; Fremdteam-Sperre bleibt;
Erstkonto-Regel bleibt; Kaskade beim Löschen.

Routen: Google- und OIDC-Callback mit gemocktem Token-Endpunkt (`msw`), je ein Gut- und ein
Ablehnungsfall; TOTP-Weiterleitung. Aussteller-Sperre für die Entra-Sammelpfade.

Am echten System (Backlog Abschnitt 5): Google und ein OIDC-Anbieter.

## 8. Reihenfolge der Umsetzung

Atomare Commits auf `dev`, jeder für sich grün.

| Nr. | Commit                                                                                   | Befund |
| --- | ---------------------------------------------------------------------------------------- | ------ |
| 1   | `fix(auth): ask for TOTP after Google sign-in and on accepting an invitation`            | S4     |
| 2   | `feat(auth)!: remove the Microsoft sign-in route; Entra ID goes through OIDC`            | S1, S8 |
| 3   | `refactor(auth): move ID token checks into one module` (keine Verhaltensänderung)        | S2     |
| 4   | `fix(auth): reject a sign-in whose ID token fails validation instead of asking userinfo` | S2, S7 |
| 5   | `feat(db): add user_identities` (Migration, Schema, Repository)                          | S3     |
| 6   | `feat(auth): sign in by issuer and subject, link by verified email only`                 | S3     |
| 7   | `feat(db): add auto_provision and default_group to identity providers`                   | S5     |
| 8   | `feat(sso): create accounts on first sign-in per provider, with a default group`         | S5, S6 |
| 9   | `feat(sso): require an allowed-domain list for team providers`                           | S3     |
| 10  | `docs: Entra ID through OIDC, stable identities, account creation through SSO`           | S8     |

Abhängigkeiten: 3 vor 4; 5 vor 6; 6 vor 8; 7 vor 8.

## 9. Entscheidungen zur Freigabe

| Nr. | Frage                                                                                            | Vorschlag                                                            |
| --- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| E1  | Microsoft-Route entfernen statt reparieren?                                                      | Ja (4.1).                                                            |
| E2  | Anderes `sub` mit derselben E-Mail beim selben Aussteller: ablehnen, Admin löst die Verknüpfung? | Ja. Die Alternative (stillschweigend neu verknüpfen) wäre wieder T3. |
| E3  | env-OIDC: `email_verified` nur bei ausdrücklichem `false` ablehnen?                              | Ja. Sonst funktioniert Entra nicht, das den Claim nicht sendet.      |
| E4  | Kontoanlage per SSO nur über Team-Provider, Google und env-OIDC bleiben an `ALLOW_REGISTRATION`? | Ja. Eine Instanz mit einem Team nutzt den Team-Provider.             |
| E5  | Standardgruppe wählbar, Vorgabe „Viewers"; Domainliste für Team-Provider Pflicht?                | Ja zu beidem.                                                        |

## 10. Umsetzung (2026-11-25)

| Commit    | Inhalt                                                                                  | Befund |
| --------- | --------------------------------------------------------------------------------------- | ------ |
| `0a72f1a` | TOTP bei jeder Ein-Faktor-Anmeldung (`auth/complete-login.ts`)                          | S4     |
| `a72e17a` | Microsoft-Route entfernt, Sperre der Entra-Sammel-Endpunkte                             | S1, S8 |
| `5ed474d` | ID-Token-Prüfung in `auth/oidc-claims.ts`, Ablehnung statt Userinfo-Rückfall, `nonce`   | S2, S7 |
| `7342cc6` | Tabelle `user_identities` (Migration 0104), `userIdentityRepository`, Repo-Gate         | S3     |
| `949f0a3` | `resolveExternalLogin`: Anmeldung über (Aussteller, `sub`), Verknüpfung nur verifiziert | S3     |
| `8d56a11` | Admin löst die Anmelde-Verknüpfung eines Mitglieds (`/api/users.unlinkSignIn`)          | S3     |
| `654a696` | Kontoanlage je Team-Provider, Standardgruppe, Pflicht-Domainliste (Migration 0105)      | S5, S6 |

Abweichungen vom Entwurf:

- Die Commits 3 und 4 aus Abschnitt 8 sind einer (`5ed474d`): Eine Umstellung ohne
  Verhaltensänderung, die im nächsten Commit sofort geändert wird, hätte nichts belegt. Ebenso
  sind 7 bis 9 einer (`654a696`), weil Schalter, Gruppe und Domainliste dieselben Dateien
  berühren.
- Google fragt Userinfo gar nicht mehr. Mit dem Scope `email` steht die Adresse immer im
  ID-Token.
- Die ID-Token-Prüfung umfasst zusätzlich `exp` und `azp` (OIDC Core 3.1.3.7).
- Die Domainliste eines Team-Providers gilt bei **jeder** Anmeldung, nicht nur bei der ersten
  Verknüpfung, und ein Team-Provider ohne Adresse im Token wird abgelehnt. Die Liste ist eine
  Zugangsregel, kein reines Verknüpfungskriterium.
- Der Weg „ein Admin löst die Verknüpfung" (Entscheidung E2) hat eine Oberfläche bekommen:
  Knopf auf der Mitgliederseite, Step-up, Owner-Schutz, Audit-Eintrag
  `user.sign_in_unlinked`.
- SAML: `subject` ist die NameID, ersatzweise die Adresse, wenn die Assertion keine NameID
  trägt.
- Kontolöschung entfernt die Verknüpfungen ausdrücklich (`deleteUserAccount`), weil das Konto
  anonymisiert und nicht gelöscht wird, die Kaskade also nicht greift. Der Datenexport enthält
  `sign_in_identities.json`.

Offen:

- R4 bleibt: Entra über OIDC ist nicht gegen einen echten Mandanten geprüft.
- Prüfung am echten System mit Google und einem OIDC-Anbieter steht aus, ebenso die
  Sichtprüfung der neuen Formularfelder und Knöpfe im Browser (375, 768, 1280 px).
- Nachtrag: Bestehende Provider lassen sich bearbeiten (`editIdentityProvider`). Zeigt ein
  Provider danach auf einen anderen Aussteller bzw. eine andere SAML-Entity, werden seine
  Verknüpfungen in derselben Transaktion entfernt, weil dieselbe Kennung dort eine andere Person
  ist. Auch das Löschen eines Providers entfernt dessen Verknüpfungen.
