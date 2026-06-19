# Architektur- & Fehlerbehandlungs-Audit — Orimora

- **Datum:** 2026-06-18
- **Branch:** `dev`
- **Anlass:** Externes Code-Review eines erfahrenen Entwicklers. Die Kernkritik
  betrifft vier architektonische Achsen: (A) Fehler-Granularität & Alerting, (B)
  Separation of Concerns / Domänenschnitt, (C) fehlendes Repository-Pattern bei
  direkten DB-Zugriffen, (D) IP-basiertes Rate-Limiting (CGNAT).
- **Vorgehen:** Die Behauptungen des Reviewers wurden am tatsächlichen Code
  verifiziert — bewusst in **beide** Richtungen (Bestätigen, wo zutreffend;
  Relativieren, wo der Code bereits Schutz hat). Referenz-Beispiel durchgehend:
  der Magic-Link-Login-Flow, da der Reviewer ihn explizit nennt.
- **Severity-Taxonomie:** HIGH / MEDIUM / LOW / INFORMATIONAL (konsistent mit
  bestehenden Audits in `audit/`). Finding-IDs sind stabil und im Code per ID
  referenzierbar.

---

## 0. Executive Summary

Die Kritik des Reviewers ist **im Kern berechtigt**, aber differenzierter als
das Feedback vermuten lässt. Die Codebase ist nicht „naiv" — sie hat an vielen
Stellen bereits gute Bausteine (fail-closed Rate-Limiter, atomarer Token-Claim,
PII-Scrubbing im Error-Tracker, ~26 typisierte Domänen-Fehlerklassen,
Dependency-Injection der DB-Handle). Das Problem ist **nicht das Fehlen guter
Teile, sondern das Fehlen einer durchgängigen Schicht-Architektur**, die diese
Teile verbindet:

1. **Fehler werden an der Route-Grenze gießkannenartig verschluckt** (HIGH).
   Konkret nachgewiesen: Im `magicLink`-Action wird _jeder_ Fehler — inkl.
   Datenbank-Ausfall beim Token-Insert — in einem einzigen `catch` gefangen, auf
   `logger.error` geloggt und mit `return { success: true }` quittiert. Der
   Error-Tracker (mit Severity-Levels `fatal|error|warning`) wird **nie**
   aufgerufen. `handleError` in `hooks.server.ts` sieht den Fehler nie, weil er
   gefangen wurde. **Ergebnis: Ein DB-Ausfall während des Logins ist für das
   Alerting unsichtbar.** Genau der vom Reviewer beschriebene Effekt.

2. **Es gibt keine Fehler-Taxonomie** (MEDIUM). Die 26 Error-Klassen sind ad hoc,
   ohne gemeinsamen Basistyp und ohne Klassifizierung nach _Kritikalität_
   (Infrastruktur vs. Fachlogik vs. Nutzer-Eingabe) oder _Retry-Fähigkeit_.

3. **Keine Application-/Use-Case-Schicht** (MEDIUM). Routen orchestrieren
   Rate-Limiting, Token-Erzeugung, Locale-Auflösung, E-Mail-Rendering und
   Queueing direkt — Domänen verschwimmen im Endpunkt.

4. **Kein Repository-Layer** (MEDIUM). Die `users`-Tabelle wird in **16+ Dateien**
   direkt manipuliert. Schema-Änderungen müssen durch viele Stellen nachgezogen
   werden — abgemildert nur durch Drizzles zentrale, typisierte Schema-Defs.

5. **Client-IP-Ermittlung hinter dem Proxy** (~~HIGH~~ → **revidiert auf LOW**, siehe
   Korrektur unten). **Erste Annahme war falsch:** Eine breitere Verifikation
   (Sweep vom 2026-06-18, nachmittags) zeigt, dass `ADDRESS_HEADER`/`XFF_DEPTH`
   **doch konfiguriert** ist — `server.js:32-44` warnt fail-loud beim Boot, wenn
   `ADDRESS_HEADER` fehlt (F-15-002), und `docker-compose.yaml:58-59` setzt den
   Default `X-Forwarded-For`/`1`. Rest-Risiko nur: `.env.example` listet die
   Variablen nicht explizit → Operatoren außerhalb des Coolify-Compose-Pfads
   könnten sie übersehen.

6. **IP-basiertes Rate-Limiting** (MEDIUM). Bestätigt, aber für den Magic-Link
   durch ein zusätzliches E-Mail-Bucket teil-mitigiert. Andere Buckets (z. B.
   `sso-discover`) sind reines IP — hier greift die CGNAT-Kritik voll.

**Gesamteinschätzung:** „Für den Moment in Ordnung, langfristig
Erweiterungs-Schmerz" — das trifft zu. Die zwei HIGH-Findings (H-1 Alerting-Blindheit,
H-2 Proxy-IP) sind allerdings **nicht** nur langfristig, sondern bereits heute
betriebsrelevant und sollten vorgezogen werden.

| ID       | Severity         | Thema                                                 | Status    |
| -------- | ---------------- | ----------------------------------------------------- | --------- |
| H-1      | HIGH             | Gießkannen-`catch` verschluckt Infra-Fehler           | offen     |
| ~~H-2~~  | ~~HIGH~~ **LOW** | Trusted-Proxy-Config — **bei Verifikation widerlegt** | revidiert |
| M-1      | MEDIUM           | Keine Fehler-Taxonomie / kein Basistyp                | offen     |
| M-2      | MEDIUM           | Kein einheitliches Error→HTTP/Alert-Mapping           | offen     |
| M-3      | MEDIUM           | Keine Application-/Use-Case-Schicht                   | offen     |
| M-4      | MEDIUM           | Kein Repository-/Data-Access-Layer                    | offen     |
| M-5      | MEDIUM           | IP-only Rate-Limit-Buckets (CGNAT)                    | offen     |
| L-1      | LOW              | `recordAuthAttempt` im Magic-Link-Pfad fehlt          | offen     |
| L-2      | LOW              | Enumeration-sichere Antwort verdeckt echte Fehler     | offen     |
| I-1..I-4 | INFO             | Was bereits gut gelöst ist                            | —         |

---

## Thema A — Fehler-Granularität & Alerting

### H-1 (HIGH) — Gießkannen-`catch` verschluckt Infrastruktur- und Fachfehler ununterscheidbar

**Ort:** `src/routes/(auth)/login/+page.server.ts:157-171`

```ts
try {
	const token = await createMagicLink(locals.db, email); // ← DB-INSERT
	const link = buildMagicLinkUrl(token);
	const locale = cookies.get(LOCALE_COOKIE_NAME) ?? 'en';
	const { subject, html, text } = renderMagicLinkEmail(link, locale); // ← Rendering
	await queueEmail(email, subject, html, text); // ← Redis/BullMQ
} catch (err) {
	logger.error('Magic link send failed', {
		error: err instanceof Error ? err.message : String(err),
	});
}
// Always return success to prevent email enumeration
return { success: true, email };
```

**Befund (verifiziert):** Drei semantisch völlig verschiedene Fehlerquellen liegen
in **einem** `try`-Block:

| Schritt                | Fehlertyp           | Kritikalität | Richtige Reaktion            |
| ---------------------- | ------------------- | ------------ | ---------------------------- |
| `createMagicLink`      | DB nicht erreichbar | **fatal**    | Alert (Pager), 503, Retry    |
| `renderMagicLinkEmail` | Template-/i18n-Bug  | error        | Alert (kein Pager), Bugfix   |
| `queueEmail`           | Redis/BullMQ down   | **fatal**    | Alert (Pager), Degraded-Mode |

Der `catch` behandelt alle gleich: Log auf `error`-Level, dann `success: true`.

**Konsequenzen:**

1. **Alerting-Blindheit.** Der Error-Tracker (`getErrorTracker().captureException`,
   `observability/error-tracker.ts`) unterstützt explizit Levels
   `fatal|error|warning` — wird hier aber **nie** aufgerufen. `handleError`
   (`hooks.server.ts:717`) fängt nur _ungefangene_ 5xx ab; durch das lokale `catch`
   erreicht der Fehler `handleError` nie. **Ein PostgreSQL-Ausfall während des
   Logins erzeugt damit keinen einzigen Tracker-Event** — nur eine Log-Zeile, die
   ohne aktive Log-Alerting-Pipeline niemand sieht.
2. **Falsches Nutzer-Signal.** Bei DB-Ausfall sieht der Nutzer „Link gesendet",
   obwohl nie ein Link erzeugt wurde. Das ist beim _Enumeration-Schutz_ gewollt für
   den Fall „User existiert nicht" — aber **nicht** für „Infrastruktur kaputt". Die
   beiden Fälle sind hier nicht trennbar (siehe L-2).
3. **Kein differenziertes Verhalten.** Bei transientem Redis-Fehler wäre ein Retry
   sinnvoll; bei einem Template-Bug nicht. Aktuell: identisch verschluckt.

**Empfehlung:** Fehler an der Quelle typisieren (siehe M-1) und an der Boundary
nach Kritikalität verzweigen:

```ts
try {
	await sendMagicLinkUseCase(locals, { email, locale });
} catch (err) {
	if (err instanceof InfrastructureError) {
		// DB/Redis: fatal → Tracker + 503, KEIN „success" vortäuschen
		getErrorTracker().captureException(err, {
			level: 'fatal',
			transaction: 'auth.magicLink',
			tags: { subsystem: err.subsystem },
		});
		return fail(503, { error: m.error_service_unavailable() });
	}
	// Fachlogik/Template: error-Level, aber Enumeration-Schutz wahren
	getErrorTracker().captureException(err, { level: 'error', transaction: 'auth.magicLink' });
}
return { success: true, email };
```

**Modell-Triage:** Opus (Fehler-Boundary ist sicherheits- und UX-kritisch; betrifft
Enumeration-Schutz).

---

### M-1 (MEDIUM) — Keine Fehler-Taxonomie; 26 Error-Klassen ohne gemeinsame Klassifizierung

**Befund:** Die Codebase definiert bereits ~26 typisierte Fehlerklassen
(`RegistrationDisabledError`, `AccessDeniedError`, `QuotaExceededError`,
`SsrfError`, `MalformedCursorError`, …). Das ist **besser** als der Reviewer
annimmt — aber:

- Es gibt **keinen gemeinsamen Basistyp** (`AppError`). Eine projektweite Suche
  nach `class AppError` liefert nichts; die Root-`CLAUDE.md` empfiehlt das Pattern
  (`throw new AppError('OPERATION_FAILED', { cause })`), es ist aber **nicht
  umgesetzt**. Das Pattern ist Doku-Anspruch ohne Implementierung.
- Keine Klassifizierung nach **Kritikalität** (`infrastructure` | `domain` |
  `validation`) oder **Retry-Fähigkeit** (`transient` vs. `permanent`). Genau diese
  Achse braucht die Boundary aus H-1, um „DB down" von „Magic-Link konnte aus
  fachlichen Gründen nicht erzeugt werden" zu trennen.
- Folge: Jeder `catch` muss per `instanceof`-Kaskade gegen Einzeltypen prüfen oder
  (häufiger) pauschal fangen.

**Empfehlung:** Schmale Basis-Hierarchie einführen, **ohne** die bestehenden
Klassen wegzuwerfen (sie erben künftig):

```ts
export abstract class AppError extends Error {
    abstract readonly kind: 'infrastructure' | 'domain' | 'validation' | 'authz';
    abstract readonly retryable: boolean;
    readonly cause?: unknown;
}
export class InfrastructureError extends AppError {
    readonly kind = 'infrastructure'; readonly retryable = true;
    constructor(readonly subsystem: 'db' | 'redis' | 'email' | 'storage', cause: unknown) { … }
}
```

Dann: `RegistrationDisabledError extends DomainError`,
`AccessDeniedError extends AuthzError` usw. Die Boundary entscheidet anhand
`kind`/`retryable`, nicht anhand von 26 Einzeltypen.

**Modell-Triage:** Opus (Design der Hierarchie); Sonnet (mechanisches Umhängen der
26 bestehenden Klassen).

---

### M-2 (MEDIUM) — Kein einheitliches Error→HTTP/Alert-Mapping an der Boundary

**Befund:** Jede Route übersetzt Fehler selbst in HTTP-Status/Form-Errors — oder gar
nicht. Es existiert kein zentraler „Boundary-Handler", der eine `AppError` auf
`(httpStatus, userMessage, trackerLevel)` mappt. Das führt zu:

- Inkonsistenten Status-Codes (mal `fail(400)`, mal `fail(429)`, mal
  verschlucktes `success`).
- Tracker-Aufrufen nur an 3 Stellen (`hooks.server.ts`, `auth/oidc/callback`,
  `auth/saml/acs`) — der Rest meldet entweder gar nichts oder verlässt sich auf das
  Hochblubbern zu `handleError`, was bei lokalem `catch` (H-1) nicht passiert.

**Empfehlung:** Eine `handleAppError(err, { transaction })`-Helferfunktion, die
zentral mappt und tracked; Routen rufen sie statt eigener `instanceof`-Logik.
`handleError` in `hooks.server.ts` bleibt der Auffang für Ungefangenes.

**Modell-Triage:** Opus (Mapping-Policy), Sonnet (Verdrahtung).

---

### L-1 (LOW) — `recordAuthAttempt` wird im Magic-Link-Pfad nicht aufgerufen

**Befund:** `observability/metrics.ts` bietet
`recordAuthAttempt(method, 'success'|'failure')`. Der Magic-Link-Pfad ruft ihn
nicht auf → die `authAttemptsTotal`-Serie ist für Magic-Link unvollständig, was
Anomalie-Erkennung (z. B. Brute-Force-Spike) verzerrt.

**Empfehlung:** `recordAuthAttempt('magic_link', outcome)` im Use-Case ergänzen.
**Modell-Triage:** Sonnet.

---

### L-2 (LOW) — Enumeration-sichere Antwort verdeckt echte Fehlerzustände

**Befund:** `return { success: true }` ist als Enumeration-Schutz korrekt für
„Account existiert (nicht)". Es verdeckt aber auch echte Infrastruktur-Ausfälle vor
dem Nutzer (siehe H-1, Konsequenz 2). Das ist ein bewusster Trade-off, aber aktuell
**implizit**.

**Empfehlung:** Den Trade-off explizit machen: bei `InfrastructureError` ein
neutrales „Bitte später erneut versuchen" (503) statt fälschlichem „Link gesendet" —
das verrät nichts über Account-Existenz und ist trotzdem ehrlich.
**Modell-Triage:** Sonnet.

---

## Thema B — Separation of Concerns / Domänenschnitt

### M-3 (MEDIUM) — Keine Application-/Use-Case-Schicht; Routen orchestrieren Domänenlogik

**Ort:** `src/routes/(auth)/login/+page.server.ts:115-171` (`magicLink`-Action)

**Befund:** Der Action vermischt mindestens fünf Verantwortlichkeiten:

1. Eingabe-Parsing/Validierung (`loginSchema.safeParse`)
2. Rate-Limiting (zwei Buckets, IP + E-Mail)
3. Token-Erzeugung (Domäne `auth`)
4. Locale-Auflösung + E-Mail-Rendering (Domäne `i18n`/`email`)
5. Queueing (Domäne `jobs`)

Das deckt sich exakt mit der Reviewer-Kritik („Verschiedenes im Endpunkt zu einer
eindeutigen Funktionalität kombiniert, ohne dass saubere Domänen geschnitten
werden"). Der Endpunkt ist Transport-Schicht (HTTP), trägt aber Geschäftslogik.

**Konsequenz:** Der Flow ist nur über die HTTP-Route testbar/aufrufbar. Ein
zweiter Auslöser (z. B. „Magic-Link erneut senden" aus dem Admin, ein CLI-Befehl,
ein Test) müsste die Orchestrierung duplizieren.

**Empfehlung:** Use-Case extrahieren — `services/auth/sendMagicLink.ts`:

```ts
export async function sendMagicLink(deps: { db; queue; clock }, input: { email; locale }) {
	const token = await magicLinkRepo.create(deps.db, input.email); // Repository (M-4)
	const { subject, html, text } = renderMagicLinkEmail(buildMagicLinkUrl(token), input.locale);
	await deps.queue.email(input.email, subject, html, text);
}
```

Die Route reduziert sich auf: parse → rate-limit → `sendMagicLink` → Antwort-Mapping.
Rate-Limiting bleibt bewusst in der Transport-Schicht (es ist HTTP-/Identitäts-nah),
die Domänenlogik wandert raus.

**Modell-Triage:** Opus (Schnitt der Use-Case-Grenzen, was Transport bleibt vs.
Domäne wird).

---

## Thema C — Datenzugriff / Repository-Pattern

### M-4 (MEDIUM) — Kein Repository-Layer; `users`-Tabelle in 16+ Dateien direkt manipuliert

**Befund (verifiziert):**

- Es existiert **kein** Verzeichnis/Pattern `repositories/` (Suche leer).
- **39 von 73** Service-Dateien führen direkt `*.insert(...)` aus.
- Allein die `users`-Tabelle wird in **16+** Dateien direkt referenziert
  (`magic-link.ts`, `gamification/service.ts`, `mcp/server.ts`, `queues/index.ts`,
  `scim/users.ts`, `account-deletion.ts`, `access-control.ts`, `avatars.ts`,
  `dashboard.ts`, `required-documents.ts`, `groups.ts`, `email-change.ts`,
  `invitations.ts`, `mentions.ts`, `notify.ts`, `teams.ts`, …).

Das bestätigt die Reviewer-Kritik direkt: Eine Schema-Änderung an `users` (Spalte
umbenennen, NOT-NULL hinzufügen, Soft-Delete-Semantik ändern) erfordert das
Durchgehen vieler Stellen.

**Differenzierung (kritisch in beide Richtungen):**

- _Abgemildert_ durch Drizzle: Das Schema ist zentral in `db/schema/` typisiert.
  Eine Spalten-Umbenennung bricht zur **Compile-Zeit** an allen Call-Sites — kein
  stiller Runtime-Bug. Das ist ein echter Unterschied zu rohem SQL und entkräftet
  den schlimmsten Teil des Reviewer-Szenarios teilweise.
- _Nicht_ abgemildert: **Semantische** Invarianten (z. B. „beim Lesen immer
  `deletedAt IS NULL` filtern", „E-Mail immer normalisiert schreiben") sind
  **nicht** zentralisiert. `email.toLowerCase().trim()` wird in `magic-link.ts`
  mehrfach wiederholt (`createMagicLink`, `findOrCreateUser`) — genau die Art
  Duplikat, die ein Repository kapseln würde. Das ist das stärkere Argument fürs
  Pattern als die reine Schema-Frage.

**Empfehlung:** Repositories **selektiv** für Aggregate mit nicht-trivialen
Invarianten einführen (`users`, `documents`, `magicLinkTokens`), nicht dogmatisch für
jede Tabelle. Ein Repository ist eine dünne Funktionssammlung über `DbOrTx`
(keine Klasse, keine ORM-Magie), die die Invarianten kapselt:

```ts
// repositories/userRepository.ts
export const userRepository = {
	findByEmail: (db: DbOrTx, email: string) =>
		db
			.select()
			.from(users)
			.where(eq(users.email, normalizeEmail(email)))
			.limit(1),
	// normalizeEmail einmal hier, nicht an 16 Stellen
};
```

Der bestehende `DbOrTx`-Parameter ist bereits die richtige Naht — Repositories
setzen darauf auf, ohne Transaktions-Komposition zu brechen.

**Modell-Triage:** Opus (welche Aggregate ein Repository verdienen, Invarianten-Inventur);
Sonnet (mechanische Extraktion je Tabelle).

---

## Thema D — Rate-Limiting & Client-Identität

### ~~H-2 (HIGH)~~ → L-3 (LOW, REVIDIERT) — Trusted-Proxy-Konfiguration

> **KORREKTUR (2026-06-18, nach breiterem Sweep):** Dieser Befund wird von HIGH auf
> LOW herabgestuft. Die ursprüngliche Suche war zu eng (nur `svelte.config.js`,
> `Dockerfile`, `docker-entrypoint.sh`). Eine vollständige Verifikation zeigt: die
> Config **existiert**. `server.js:32-44` liest `ADDRESS_HEADER`/`XFF_DEPTH` und gibt
> beim Boot in Produktion eine **fail-loud Warnung** aus, wenn `ADDRESS_HEADER` fehlt
> (Finding F-15-002). `docker-compose.yaml:58-59` setzt den Default
> `ADDRESS_HEADER=${ADDRESS_HEADER:-X-Forwarded-For}` und `XFF_DEPTH=${XFF_DEPTH:-1}`,
> dokumentiert in `docs/.../coolify.mdx`. `getClientAddress()` liefert damit hinter
> Coolify/Traefik die echte Client-IP. **Verbleibendes Rest-Risiko (LOW):**
> `.env.example` listet `ADDRESS_HEADER`/`XFF_DEPTH` nicht explizit → wer außerhalb
> des Coolify-Compose-Pfads deployt, könnte sie übersehen und damit auf die
> Socket-Peer-IP zurückfallen. **Empfehlung:** beide Variablen mit Kommentar in
> `.env.example` aufnehmen. Die CGNAT-Kritik (M-5) bleibt davon unberührt gültig.
>
> _Lehre für dieses Audit-Format: Negativ-Befunde („X ist nicht konfiguriert")
> brauchen einen vollständigen Such-Sweep inkl. `server.js`/Compose-Dateien, bevor
> sie als HIGH eingestuft werden. Untenstehender Originaltext bleibt zur
> Nachvollziehbarkeit erhalten, ist aber **überholt.**_

**~~Befund~~ (ÜBERHOLT):** Suche nach `ADDRESS_HEADER`/`XFF_DEPTH` in
`svelte.config.js`, `.env.example`, `Dockerfile`, `docker-entrypoint.sh`: **leer**.
Orimora läuft mit `adapter-node` hinter Coolifys Traefik (siehe Deployment-Regeln
in `CLAUDE.md`). `getClientAddress()` von `adapter-node` gibt **ohne**
`ADDRESS_HEADER`-Konfiguration den **direkten Socket-Peer** zurück — also die IP des
Traefik-Containers, **nicht** die des Clients.

**Konsequenz — das ist die eigentlich kritische Variante der CGNAT-Kritik:**

- **Variante A (wahrscheinlich):** Alle Requests tragen die Proxy-IP. Dann teilen
  sich **100 % der Nutzer ein einziges Rate-Limit-Bucket**. Das Magic-Link-Limit von
  „5/min pro IP" wird global → bereits wenige gleichzeitige Logins sperren **alle**
  aus. Das ist CGNAT-Kollateral auf die Spitze getrieben — nicht 1000 Haushalte,
  sondern _alle_ Nutzer auf einer IP.
- **Variante B (falls XFF naiv vertraut wird):** `X-Forwarded-For` ist
  client-spoofbar, solange `XFF_DEPTH` nicht korrekt auf die Anzahl vertrauenswürdiger
  Proxies gesetzt ist → ein Angreifer umgeht jedes IP-Rate-Limit durch rotierende
  Header.

Zusätzlich betrifft das **53 Call-Sites** von `getClientAddress()`, darunter die in
**Audit-Logs** geschriebenen `ipAddress`-Felder (`api-helpers.ts:257`,
`scim/http.ts:108`, Identity-Admin-Routen). Forensik-/Security-Logs würden dann
durchgehend die Proxy-IP statt der echten Client-IP festhalten — ein eigenständiges
Security-/Compliance-Problem.

**Empfehlung (vorrangig):**

1. `ADDRESS_HEADER=X-Forwarded-For` **und** `XFF_DEPTH=<Anzahl vertrauenswürdiger
Proxies>` setzen (Coolify/Traefik = i. d. R. `1`), dokumentiert in
   `.env.example` + Deployment-Regeln.
2. Verifizieren, dass Traefik den Header setzt/überschreibt (nicht durchreicht).
3. Erst **danach** ist IP-basiertes Rate-Limiting überhaupt sinnvoll bewertbar
   (M-5).

**Modell-Triage:** Opus (Trust-Boundary-Korrektheit ist sicherheitskritisch; falsche
`XFF_DEPTH` ist selbst eine Lücke).

---

### M-5 (MEDIUM) — IP-basierte Rate-Limit-Buckets treffen CGNAT-Nutzer

**Ort:** `login/+page.server.ts:83` (`sso-discover:ip:`), `:132` (`magic-link:ip:`)

**Befund:** Die Reviewer-Kritik ist korrekt: Buckets werden über
`magic-link:ip:${clientIp}` / `sso-discover:ip:${clientIp}` gebildet. Unter CGNAT
(Carrier-Grade NAT) teilen sich viele Haushalte eine IPv4 — ein Limit von 5–10/min
kann legitime Nutzer hinter demselben Carrier aussperren.

**Differenzierung (kritisch):**

- _Teil-mitigiert beim Magic-Link:_ Es gibt **zusätzlich** ein E-Mail-Bucket
  (`magic-link:email:${email}`, 3/10min, Zeile 145). Die eigentliche
  Missbrauchs-Dimension (ein Account/eine E-Mail spammen) ist also primär über die
  E-Mail abgesichert; das IP-Bucket ist sekundär. Das ist besser als „nur IP".
- _Nicht mitigiert:_ `sso-discover` (Zeile 83) ist **reines IP-Bucket** (10/min,
  fail-closed) ohne zweite Dimension → hier greift die CGNAT-Kritik voll. Bei
  fail-closed + CGNAT + Redis-Blip kann ein ganzer Carrier-Block die SSO-Discovery
  verlieren.

**Empfehlung:**

1. **Account-/E-Mail als primären Schlüssel**, IP nur als **sekundäre, weitere**
   Dimension mit **deutlich höherem** Schwellwert (IP-Limit dann als grober
   DoS-Schutz, nicht als Account-Schutz).
2. Für unauthentifizierte Discovery zusätzlich PoW/CAPTCHA-Eskalation statt harter
   IP-Sperre erwägen.
3. Hängt von H-2 ab — ohne korrekte Client-IP ist jede IP-Strategie wertlos.

**Modell-Triage:** Sonnet (Bucket-Schlüssel-Strategie, sobald H-2 geklärt ist).

---

## Was bereits gut gelöst ist (INFORMATIONAL — Gegengewicht zur Kritik)

- **I-1 — Atomarer Token-Claim.** `verifyMagicLink` (`magic-link.ts:72`) nutzt ein
  einziges `UPDATE … WHERE usedAt IS NULL … RETURNING` → keine SELECT-then-UPDATE-Race.
  Sauber gelöst und dokumentiert (F-01-009).
- **I-2 — Fail-closed Rate-Limiter mit bewusster Policy.** `rate-limit.ts`
  unterscheidet fail-open (Verfügbarkeit) vs. fail-closed (Sicherheit) explizit und
  loggt fail-closed auf `error`-Level für Alerting. Der Mechanismus ist gut — er wird
  nur durch H-2 (falsche Client-IP) unterlaufen.
- **I-3 — Error-Tracker mit PII-Scrubbing.** `error-tracker.ts` scrubt
  URL-Credentials, Bearer, JWT, E-Mail, Keys vor Versand; Levels `fatal|error|warning`
  vorhanden. Die Infrastruktur für differenziertes Alerting **existiert** — sie wird
  in den Action-`catch`-Blöcken nur nicht genutzt (H-1).
- **I-4 — DB-Handle wird injiziert (`DbOrTx`).** Services nehmen `db` als Parameter
  statt globalem Import → die Naht für Transaktionen **und** für künftige Repositories
  ist bereits da. Das senkt die Kosten von M-4 erheblich.

---

## Empfohlene Reihenfolge

1. ~~**H-2**~~ — **revidiert (s. o.)**: Config existiert bereits. Nur noch
   `.env.example` um `ADDRESS_HEADER`/`XFF_DEPTH` ergänzen (LOW, trivial).
2. **M-1** — `AppError`-Basishierarchie (`kind`/`retryable`) einführen, bestehende 26
   Klassen umhängen. Fundament für H-1/M-2.
3. **H-1** — Magic-Link-`catch` nach Kritikalität verzweigen, Tracker mit Level
   aufrufen. Baut auf M-1.
4. **M-2** — zentralen `handleAppError`-Boundary-Helfer, Routen umstellen.
5. **M-3** — `sendMagicLink`-Use-Case als Referenz-Refactor extrahieren (Pilot für
   das Schicht-Pattern).
6. **M-4** — `userRepository`/`magicLinkRepository` als Pilot, dann selektiv weitere
   Aggregate.
7. **M-5** — Rate-Limit-Schlüssel auf Account-primär umstellen.
8. **L-1/L-2** — Auth-Metrik + ehrliche Infra-Antwort nachziehen.

Schritte 2–6 sollten **am Magic-Link-Flow als Referenz** durchgeführt werden (der
Reviewer hat ihn als Beispiel genannt) und dann als Muster auf andere Flows
ausgerollt — nicht als Big-Bang-Refactor.

---

## Anhang — Verifikations-Evidenz

- Gießkannen-`catch`: `login/+page.server.ts:157-171` (drei Subsysteme, ein `catch`,
  `return success`, kein Tracker-Aufruf).
- Tracker-Levels vorhanden, aber nur 3 Call-Sites: `error-tracker.ts:22`
  (`'fatal'|'error'|'warning'`); Aufrufer `hooks.server.ts:732`,
  `auth/oidc/callback/+server.ts`, `auth/saml/acs/+server.ts`.
- 26 Domänen-Fehlerklassen, kein `AppError`-Basistyp (`grep "extends Error"` /
  `grep "class AppError"` leer in `src/lib`).
- 39/73 Service-Dateien mit direktem `.insert(`; `users`-Tabelle in 16+ Dateien.
- `getClientAddress()` an 53 Call-Sites; kein `ADDRESS_HEADER`/`XFF_DEPTH` in
  `svelte.config.js`/Env/Dockerfile.
- Rate-Limit-Buckets: `magic-link:ip:` (5/min) + `magic-link:email:` (3/10min);
  `sso-discover:ip:` (10/min, reines IP).
