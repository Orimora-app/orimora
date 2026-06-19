# Antipattern-Inventur („Schludrigkeits-Landkarte") — Orimora

- **Datum:** 2026-06-18
- **Branch:** `dev`
- **Anlass:** Das externe Review nannte vier Schwächen am Magic-Link-Beispiel. Diese
  Inventur prüft, **wo überall in der Codebase** dieselben Muster auftreten — die
  Kritik ist systemisch, nicht punktuell.
- **Methodik:** Vier parallele Sweeps (Fehlerbehandlung, Domänen-Vermischung,
  DB-Streuung, Rate-Limiting/Cross-Cutting) über `src/**` ohne Tests, plus
  deterministische `ripgrep`-Gegenprüfung. Befunde wurden **kritisch gefiltert**:
  technisch legitime „Schludrigkeit" (z. B. `catch {}` bei `controller.close()`) ist
  als Rauschen markiert und nicht mitgezählt.
- **Schwester-Dokumente:**
  `audit/2026-06-18-architektur-fehlerbehandlung-audit.md` (Detail-Audit am
  Magic-Link), `audit/2026-06-18-architecture-target-pattern.md` (Zielarchitektur &
  Migration).

> **Wichtige Selbstkorrektur:** Das erste Audit stufte fehlende Trusted-Proxy-Config
> (H-2) als HIGH ein. Dieser Sweep hat das **widerlegt** — `ADDRESS_HEADER`/`XFF_DEPTH`
> ist konfiguriert (`server.js:32-44` fail-loud, `docker-compose.yaml:58-59`). H-2 ist
> auf LOW revidiert. Methodische Lehre: Negativ-Befunde brauchen einen vollständigen
> Such-Sweep, bevor sie als HIGH gelten.

---

## 0. Gesamtbild auf einen Blick

| Achse                              | Hauptmetrik                                                                                                                                                                                   | Bewertung                                                                                                |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **A — Fehlerbehandlung**           | ~60 fragwürdige `catch` (8 Gießkannen, 14 Swallow, ~19 leer, 14 ohne Infra-Eskalation, 13 generisch). Error-Tracker nur in **2** Nicht-Tracker-Dateien aufgerufen.                            | **Systemisch.** Die Magic-Link-Stelle ist Symptom, nicht Ausreißer.                                      |
| **B — Domänen-Vermischung**        | **28 Handler** über 23 Dateien mit Mehr-Concern-Orchestrierung (von ~240 Handlern). Hotspots: `api/v1/documents/*`, OAuth/SAML-Callbacks, `documents.export/publish`.                         | **Konzentriert.** ~88 % der Routen sind okay; das Problem ballt sich an wenigen, aber wichtigen Stellen. |
| **C — DB-Streuung / Repository**   | `users` in **15** Schreib-Files; **keine** zentrale E-Mail-Normalisierung (18 Inline-Stellen); **13 von 26** Document-Readern **ohne** `deletedAt`-Filter → **echter Bug** in `backlinks.ts`. | **Systemisch + Bug.** Stärkstes Argument für (selektive) Repositories.                                   |
| **D — Rate-Limit / Cross-Cutting** | **12** reine IP-Buckets, davon mehrere auf unauth. Endpunkten (CGNAT-Restrisiko). Audit-Log-`ipAddress`-Block ~40× near-dupliziert. Zod-`safeParse`-Boilerplate ~145×.                        | **Teilweise valide.** Trusted-Proxy ist gelöst; Bucket-Strategie + Cross-Cutting-Duplikate bleiben.      |

**Kernbefund:** Die Codebase ist überwiegend solide, hat aber **zwei systemische
Lücken mit echtem Risiko** — (1) Fehler werden nicht nach Kritikalität getrennt und
eskalieren nicht zum Alerting; (2) Daten-Invarianten (Soft-Delete, E-Mail-Norm,
Access-Predicate) sind verstreut und driften, was bereits zu einem konkreten Bug
geführt hat. Domänen-Vermischung und Rate-Limit-Strategie sind eher Wartbarkeits-
als Korrektheits-Probleme.

---

## Achse A — Fehlerbehandlung: nicht getrennt, eskaliert nicht

### Zahlen

- **8× Gießkannen-Catch** (mehrere Subsysteme in einem `try`, einheitlich behandelt).
- **~14× Swallow** (nur loggen, dann weiter — Aufrufer erfährt nichts).
- **~19× leeres `catch {}`** — davon ca. ⅓ legitim (Stream-Cleanup), ⅔ verdecken echte Fehler.
- **14× keine Infra-Eskalation** (DB/Redis/Storage-Fehler nur `logger.error`, kein Error-Tracker).
- **13× generisches Mapping** (verschiedene Fehlertypen → eine generische Antwort).
- **Positiv:** **0** Verstöße gegen „kein try/catch um den ganzen Handler" — die
  Projektregel wird eingehalten.
- **Strukturelle Wurzel:** Der Error-Tracker (`getErrorTracker()`) wird **nur in 2**
  Nicht-Tracker-Dateien aktiv aufgerufen (`auth/oidc/callback`, `auth/saml/acs`).
  Alles andere verlässt sich aufs Hochblubbern zu `handleError` — was bei lokalem
  `catch` nie passiert. **Das ist die Alerting-Blindheit aus H-1, codebase-weit.**

### Hotspots (priorisiert nach echtem Risiko)

| #   | Ort                                                       | Kat                             | Warum es zählt                                                                                                                                                            |
| --- | --------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `services/notify.ts:182, :378`                            | Gießkanne                       | DB + Email + Push + Bus in einem `catch`; ein DB-Ausfall sieht aus wie ein Render-Bug, nichts eskaliert.                                                                  |
| 2   | `queues/index.ts:181/189/214/219` + `webhooks.ts:182/202` | keine Infra-Eskalation          | Webhook-Delivery-Records gehen bei DB-Störung **still** verloren; Operator merkt nichts.                                                                                  |
| 3   | `collaboration/hocuspocus.ts:299`                         | Gießkanne (sicherheitskritisch) | Auth + Permission + MFA + Resource-Access in einem `try`; nur `CollabAuthRejection` differenziert — Infra-Fehler kann wie Zugriffsverweigerung aussehen (oder umgekehrt). |
| 4   | `services/backup.ts:104/156/460`                          | leeres `catch {}`               | Korrupte Metadaten/FS-Fehler werden als „kein Eintrag" gelesen → **Datenverlust-Risiko bei Restore**.                                                                     |
| 5   | `services/git-mirror-core.ts:117/213/222`                 | leeres `catch {}`               | SSRF-/FS-Probleme an extern-URL-verarbeitendem Code werden zu „leerem Ergebnis".                                                                                          |
| 6   | `api/ai.images.generate/+server.ts:226/254/280`           | keine Infra-Eskalation          | SSRF-, Disk-Write-, unlink-Fehler nur geloggt — genau die Infra-Klasse, die laut `CLAUDE.md` eskalieren MUSS.                                                             |
| 7   | `scim/v2/{Users,Groups}/**`                               | generisch                       | Alle Fehler über `scimErrorResponse(err)` ohne `instanceof` — Provisioning-Infra- vs. Validierungsfehler nicht unterscheidbar.                                            |
| 8   | `auth/{google,microsoft,oidc}/callback`                   | Gießkanne + leer                | Wiederkehrend: leere ID-Token-Decode-`catch` + ein Gießkannen-`catch` um User-Create+Session+Cookie → jeder Auth-Infra-Fehler wird zum selben generischen Login-Redirect. |

### Positive Referenzen (als Vorbild für die Migration)

- `api/v1/documents/[id]/+server.ts:120-135` — enge `try/catch` + `mapAccessDeniedError()`, sauberes `instanceof`-Mapping auf 403/404, Rest rethrow.
- `services/folder-git-mirror.ts:336-358` — mehrschichtige Eskalation: Credentials scrubben → Failure in DB → UI-Text → rethrow für BullMQ-Retry → Auto-Pause.
- `auth/oidc/callback/+server.ts:173-201` — ruft `getErrorTracker().captureMessage()` mit Kontext; `instanceof SsrfError` (warn bei erwarteter Ablehnung, sonst rethrow).

---

## Achse B — Domänen-Vermischung: konzentriert an wenigen Hotspots

### Quote

- **~240** Handler geprüft (`+page.server.ts` / `+server.ts`), **28** mit echter
  Mehr-Concern-Vermischung (~12 %). Die große Mehrheit delegiert sauber — das Problem
  ist **konzentriert**, nicht flächig.

### Schwerpunkte (die „fetten" Handler)

| Ort                                                  | Vermischte Concerns                                                                        | ~Zeilen    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------- |
| `api/v1/documents/[id]/+server.ts` PATCH             | Fat Body + Biz-Rules (content/text/title/publish-Branching) + Event-Detection + Inline-ACL | ~150       |
| `api/v1/documents/+server.ts` GET/POST               | Filter-Orchestrierung + Inline API-Key-Access-Map + Markdown-Conversion + publish-Event    | ~112 / ~88 |
| `api/documents.export/+server.ts` GET                | Markdown-Conversion + ZIP-Packing + Frontmatter (3 Formate) + Attachments inline           | ~129       |
| `api/documents.publish/+server.ts` POST              | findDocument×2 + publish-State-Logik + Gamification + Notification-Dispatch                | ~83        |
| `auth/{oidc,google,microsoft}/callback` + `saml/acs` | Externer Fetch + direkter DB-Zugriff + User-Provisioning/Linking inline                    | ~75–95     |
| `api/ai.images.generate/+server.ts` POST             | Crypto (Token) + DB-Persistenz + externer Provider-Call                                    | ~130       |
| `api/invitations.create/+server.ts` POST             | DB-Insert + Email-Rendering inline + queueEmail + Biz-Rules                                | ~102       |

**Muster-Beobachtung:** Die häufigste _leichte_ Form ist `DIRECT_DB + BIZ_RULES` als
dünner Ownership-/Team-Gate vor dem Service-Call (z. B. `tagPermissions.*`,
`apiKeys.*`, `reactions.toggle`). Grenzwertig akzeptabel, aber **wiederholt sich** —
gehört in `access-control`. Die _schweren_ Fälle ballen sich bei `api/v1/documents/*`,
den **OAuth/SAML-Callbacks** (4× nahezu identischer User-Linking-Code → klarer
Kandidat für einen gemeinsamen `oauthLogin`/`provisionUser`-Use-Case) und
`documents.export/publish`.

### Positive Referenzen

`api/tags.create`, `api/collections.create`, `api/search`, `api/users.uploadAvatar`,
`api/teams.uploadLogo` — alle dünn: Zod → genau ein Service → Fehler-Mapping. **Das
ist der Zielzustand.**

---

## Achse C — DB-Streuung & verstreute Invarianten (stärkstes Argument, enthält echten Bug)

### Tabellen→Files-Matrix (Schreibzugriffe, Auszug)

| Tabelle                         | #Files schreibend | #Files lesend | Bewertung                                                                        |
| ------------------------------- | ----------------- | ------------- | -------------------------------------------------------------------------------- |
| **users**                       | **15**            | 38            | **Schlimmster Fall.** 11 Services + 2 Auth-Routes + SCIM + Setup + Gamification. |
| teams                           | 7                 | 18            | hoch                                                                             |
| apiKeys                         | 4                 | 7             | mittel (streut in fremde Services: folder-connections, users)                    |
| notifications                   | 4                 | 2             | mittel                                                                           |
| collections / groups / sessions | je 3              | 14 / 10 / 3   | mittel                                                                           |
| **documents**                   | **2**             | 26            | **Vorbild.** Schreiben bereits in `services/documents.ts` zentralisiert.         |
| magicLinkTokens                 | 1                 | —             | gut (gekapselt)                                                                  |

**Pointe:** `documents` zeigt, dass Zentralisierung im selben Codebase **funktioniert**
(2 Schreib-Files). `users` ist das Gegenteil (15) — und trägt zugleich die
nicht-zentralisierte E-Mail-Normalisierung. Die Streuung ist also kein Naturgesetz,
sondern inkonsistent gelebt.

### Verstreute Invarianten — hier liegt das echte Risiko

- **C1 — E-Mail-Normalisierung:** **Kein** zentraler `normalizeEmail`-Helper.
  `.toLowerCase().trim()` inline in **18 Dateien** (magic-link, scim/users,
  email-change, invitations, identity-providers, webauthn, mcp/server, diverse
  Routen). Jede Stelle baut die Identitäts-Normalisierung selbst nach → Drift-Gefahr
  (eine Stelle vergisst `.trim()` → „User existiert nicht").
- **C2 — Soft-Delete-Filter (ECHTER BUG):** Nur 3 Tabellen haben `deletedAt`
  (documents, collections, comments). Der `isNull(deletedAt)`-Lesefilter ist in 17
  Dateien wiederholt — und **von 26 Files, die `from(documents)` lesen, erwähnen 13
  gar kein `deletedAt`.** Bestätigt fehlerhaft: **`services/backlinks.ts:53-54`**
  filtert nur `eq(documents.teamId, …)` → **löst Backlinks auf soft-gelöschte
  Dokumente auf.** Weitere Verdachtskandidaten ohne Filter: `hocuspocus.ts`,
  `notifications.ts`, `notify.ts`, `tag-filter.ts`, `api-key-access.ts`,
  `subscribers/git-mirror-folder.subscriber.ts` und mehrere Routen
  (`ai.images.generate`, `apiKeys.setDocumentOverride`, `attachments.upload`,
  `documents.convertToTemplate`, `uploads/attachments/[teamId]/[filename]`).
  → **Diese sollten einzeln verifiziert werden** (separates Folge-Ticket).
- **C3 — Access-Predicate:** `buildDocumentReadAccessPredicate` (in
  `access-control.ts`) existiert, wird aber **nur von 1 File** (`search.ts`)
  importiert. Und es enthält **selbst keinen** `deletedAt`-Filter → der Caller muss
  Soft-Delete separat anhängen (Doppel-Streuung). Inline-Nachbauten der
  Permission-Logik in 4 weiteren Files.

### Routen mit direktem DB-Write (umgehen die Service-Schicht)

8 Routen: `onboarding`, `settings/team`, `ai.images.generate`,
`apiKeys.setRestrictedMode`, `documents.convertToTemplate`, `teams.updatePreferences`,
`auth/oidc/callback`, `auth/saml/acs`.

### Stärkste Repository-Kandidaten

1. **users (15)** — zugleich Träger der E-Mail-Norm-Streuung. **Pilot.**
2. **documents** — schon zentralisiert, aber Soft-Delete/Access als by-default-Invariante kapseln (löst C2/C3).
3. teams (7) · 4. apiKeys (4) · 5. notifications (4).

---

## Achse D — Rate-Limiting & Cross-Cutting

### Rate-Limit-Buckets

- **12 reine IP-Buckets**, alle korrekt `failClosed: true`. Auf **unauthentifizierten**
  Endpunkten (CGNAT-Restrisiko): alle OAuth/SSO-Init-Routen, `oauth/token`,
  `oauth/register`, beide Passkey-Routen, Magic-Link-`verify`, `sso-discover`.
  Beispiel-Schmerz: `passkey:authenticate` mit 5/60s pro IP kann **ein ganzes Büro
  hinter einer NAT-IP** aussperren.
- **Mixed (gut):** Magic-Link-**send** (IP + Email), globaler `/api/*`-Limiter
  (user→key→IP-Fallback).
- **~17 Account/User/Team-Buckets** — vorbildlich identitätsgebunden.
- **Trusted-Proxy:** **gelöst** (`ADDRESS_HEADER`/`XFF_DEPTH`, s. Korrektur oben). Die
  IP-Buckets bekommen also die echte Client-IP — die CGNAT-Kritik bleibt aber für
  geteilte Carrier-IPs gültig (M-5 im ersten Audit).

### `getClientAddress()` — 53 Call-Sites

- **~12** als Rate-Limit-Key, **~40** als Audit-Log-`ipAddress`. Da Trusted-Proxy
  korrekt konfiguriert ist, sind die Audit-IPs **valide** (entgegen der ersten
  Befürchtung). Der `ipAddress:`-Audit-Block ist aber der **meist-duplizierte**
  Cross-Cutting-Schnipsel (~40 near-identische Kopien, nur teils via
  `api-helpers.ts:257` zentralisiert).

### Weitere Cross-Cutting-Duplikate

- **Auth/Permission:** teils zentralisiert (`requireAuth`/`requireUser`/
  `requireApiOrCapability` in ~108 Routen), aber der **Capability + Resource-Zwei-Schritt
  wird pro Handler neu zusammengesetzt** — kein einheitlicher Guard-Wrapper.
- **Zod-Boilerplate:** `safeParse` ~145×; das `if (!parsed.success) return fail(...)`-Idiom
  ist fast überall kopiert. `parseBody`/`parseQuery`-Helper existieren, werden aber
  **inkonsistent** genutzt.
- **Pagination:** Dual-Pattern — neuer Cursor-Helper (`utils/cursor-pagination.ts`)
  vs. handgerollte Offset-Pagination in älteren Endpunkten.
- **CSRF:** bewusst kein Token (`SameSite=Lax`, dokumentiert) — **kein** Duplikat,
  saubere Einzelstrategie.

---

## Querschnitt: echte Bugs vs. Architektur-Schulden

**Sofort verifizieren / fixen (Korrektheit, nicht nur Architektur):**

1. **C2 — `backlinks.ts` Soft-Delete-Leak** (bestätigt) + die 12 weiteren
   `from(documents)`-Reader ohne `deletedAt` einzeln prüfen. _Potenziell Datenleck:
   soft-gelöschte Inhalte tauchen in Backlinks/Notifications/Suche auf._
2. **A-Hotspot 2 — Webhook-Delivery-Records** gehen bei DB-Störung still verloren
   (keine Infra-Eskalation).
3. **A-Hotspot 4 — `backup.ts` leere `catch {}`** in der Restore-Metadaten-Logik
   (Datenverlust-Risiko bei Restore).

**Architektur-Schuld (kein akuter Bug, aber Erweiterungs-Bremse):**

4. Fehlende Fehler-Taxonomie + Boundary-Eskalation (Achse A, breit).
5. Fehlende Use-Case-Schicht an den 28 fetten Handlern (Achse B).
6. Fehlende Repositories/zentrale Invarianten (Achse C).
7. IP-Bucket-Strategie auf unauth. Endpunkten (Achse D / M-5).

---

## Hotspot-Heatmap (wo sich die Schuld ballt)

| Bereich                                      | A   | B   | C            | D   | Gesamt        |
| -------------------------------------------- | --- | --- | ------------ | --- | ------------- |
| `services/notify.ts`                         | ●●  |     | ○            |     | hoch          |
| `services/webhooks.ts` + `queues/index.ts`   | ●●  |     |              |     | hoch          |
| `auth/*/callback` + `saml/acs`               | ●●  | ●●  | ○            | ○   | **sehr hoch** |
| `api/v1/documents/*`                         | ○   | ●●  | ○            |     | hoch          |
| `services/backup*.ts` + `git-mirror-core.ts` | ●●  |     |              |     | hoch          |
| `services/backlinks.ts`                      |     |     | **●● (Bug)** |     | hoch          |
| `scim/v2/*`                                  | ●●  |     |              |     | mittel        |
| `users`-schreibende Files (15)               |     | ○   | ●●           |     | hoch          |

● = mehrere gravierende Funde · ○ = vorhanden/leicht. **Auth-Callbacks** und **die
DB-Invarianten rund um `documents`/`users`** sind die dichtesten Cluster — dort zuerst
ansetzen.

---

## Priorisierung (konkret)

| Prio | Maßnahme                                                                                    | Achse | Aufwand |
| ---- | ------------------------------------------------------------------------------------------- | ----- | ------- |
| P0   | `backlinks.ts` Soft-Delete fixen + die 12 Reader-Kandidaten verifizieren                    | C2    | S–M     |
| P0   | Webhook-Delivery + backup-Metadaten: Infra-Eskalation/echte Fehler statt Swallow            | A     | S       |
| P1   | Fehler-Taxonomie (`AppError` mit `kind`/`retryable`) + `handleAppError`-Boundary            | A     | M       |
| P1   | `userRepository` + zentraler `normalizeEmail` als Pilot                                     | C     | M       |
| P2   | `documentRepository` mit by-default Soft-Delete + Access-Predicate (löst C2/C3 strukturell) | C     | M–L     |
| P2   | OAuth/SAML-Callbacks auf gemeinsamen `provisionUser`-Use-Case ziehen                        | B     | M       |
| P2   | `api/v1/documents/*`-Handler entschlacken                                                   | B     | M       |
| P3   | IP-Buckets auf unauth. Endpunkten um Account-/Eskalations-Dimension ergänzen                | D/M-5 | M       |
| P3   | `.env.example` um `ADDRESS_HEADER`/`XFF_DEPTH` ergänzen                                     | D/L-3 | XS      |
| P3   | `parseBody`/`parseQuery` + Guard-Wrapper konsequent ausrollen                               | D     | L       |

Details zur Ziel-Architektur und zum Migrationsweg:
`audit/2026-06-18-architecture-target-pattern.md`.
