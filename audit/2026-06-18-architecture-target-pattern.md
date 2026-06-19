# Ziel-Architektur & Migrationspfad — Orimora

- **Datum:** 2026-06-18
- **Status:** Vorschlag zur Diskussion. Akzeptierte Teile wandern anschließend in die
  `CLAUDE.md`-Hierarchie (Source of Truth für Regeln) — primär
  `src/lib/server/services/CLAUDE.md` und `src/routes/CLAUDE.md`.
- **Grundlage:** `audit/2026-06-18-antipattern-inventory.md` (die Befunde) und
  `audit/2026-06-18-architektur-fehlerbehandlung-audit.md` (das Magic-Link-Detail).
- **Ziel des Dokuments:** **ein** wiederverwendbares Schicht- und Fehler-Pattern, das
  alle vier Review-Kritiken strukturell adressiert — statt vier Einzelfixes.

---

## 0. Leitprinzipien (und was wir bewusst NICHT tun)

Das Review fordert „saubere Domänen, Separation of Concerns, Repositories". Diese
Begriffe werden oft als Dogma missbraucht. Unsere Leitplanken:

1. **Invarianten zentralisieren, nicht Code-Schichten multiplizieren.** Eine
   Abstraktion verdient ihr Dasein nur, wenn sie eine _Regel_ schützt (Soft-Delete,
   E-Mail-Norm, Access-Predicate) oder _Orchestrierung_ kapselt. Eine Schicht, die
   nur durchreicht (anämisches Repository, das `db.select()` wrappt), ist
   **Boilerplate** und wird abgelehnt.
2. **Korrektur der Review-Begründung:** Das Repository schützt **nicht** primär vor
   Schema-Änderungen — das tut Drizzle bereits zur Compile-Zeit. Es schützt vor
   **verstreuter Semantik**. Das ist der echte Treiber (siehe C2-Bug in der Inventur).
3. **Pragmatismus vor Reinheit.** SvelteKit-Routen _sind_ legitim die
   Transport-Schicht. Wir bauen **kein** Hexagonal/Ports-&-Adapters,
   keine Mapper-DTOs zwischen jeder Schicht, keine Interfaces „für später".
4. **Konvention ohne Gate verrottet.** Jede neue Regel bekommt ein **automatisiertes
   CI/Lint-Gate**, das _neue_ Verstöße blockt. Ohne Gate ist die Migration in 6
   Monaten wieder zerlaufen.
5. **Strangler-Fig, kein Big-Bang.** 73 Services werden nicht umgeschrieben. Neue
   Regel gilt ab sofort für _neuen_ Code; Bestand wird _inkrementell_ nachgezogen,
   beginnend bei den Hotspots.

---

## 1. Das Schichtmodell (4 Schichten, klare Verantwortung)

```
┌─────────────────────────────────────────────────────────────┐
│ 1. TRANSPORT      src/routes/**  (+page.server.ts, +server.ts)│
│    – HTTP rein/raus, Zod-Parse, Auth-Guard, Rate-Limit,       │
│      Fehler→HTTP-Mapping. KEINE Geschäftslogik, KEIN db.*      │
├─────────────────────────────────────────────────────────────┤
│ 2. APPLICATION / USE-CASE   services/<domain>/<verb>.ts        │
│    – orchestriert EINEN fachlichen Vorgang über mehrere        │
│      Domänen/Repos/Queues hinweg. Wirft typisierte AppError.   │
├─────────────────────────────────────────────────────────────┤
│ 3. DOMAIN SERVICE   services/<domain>.ts                       │
│    – fachliche Einzeloperationen + Invarianten einer Domäne.   │
│      (Viele bestehende Services sind schon hier.)              │
├─────────────────────────────────────────────────────────────┤
│ 4. DATA ACCESS / REPOSITORY   repositories/<table>.ts          │
│    – einzige Stelle mit db.insert/update/delete für ein        │
│      Aggregat; kapselt Soft-Delete, Normalisierung, Predicate. │
└─────────────────────────────────────────────────────────────┘
```

**Abhängigkeitsrichtung:** nur nach unten. Eine Route ruft einen Use-Case/Service,
nie direkt ein Repository und nie `db.*`. Ein Repository ruft nie einen Service.

**Realismus:** Schicht 2 und 3 verschmelzen für einfache Fälle. Ein Endpunkt, der nur
_eine_ Domänenoperation macht (z. B. `tags.create`), ruft direkt den Domain-Service —
ein eigener Use-Case wäre Overhead. Eine eigene Schicht 2 entsteht **nur** bei
**Mehr-Domänen-Orchestrierung** (die 28 fetten Handler aus der Inventur).

### Was in welcher Schicht verboten ist

| Schicht    | verboten                                                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Transport  | `locals.db.insert/update/delete`, Crypto/Token-Erzeugung, Email-Rendering, externe Calls, >~40 Zeilen Logik, Geschäftsregeln |
| Use-Case   | `instanceof`-Fehler-Mapping auf HTTP (gehört in Transport)                                                                   |
| Repository | Domänen-/Permission-Logik, andere Repos/Services aufrufen, Events publishen                                                  |

---

## 2. Repository-Konvention (selektiv, funktional, invariantengetrieben)

**Wann ein Repository?** Nur wenn mindestens eines zutrifft:

- die Tabelle wird in **≥4 Dateien** geschrieben (users=15, teams=7, apiKeys=4 …), **oder**
- sie trägt eine **Invariante**, die heute verstreut ist (Soft-Delete, Normalisierung,
  Access-Predicate).

Tabellen mit 1–2 Schreib-Files und ohne Invariante (z. B. `magicLinkTokens`) brauchen
**kein** Repository — das wäre Punkt-0.1-Verstoß.

**Form:** Eine **dünne Funktionssammlung über `DbOrTx`** (kein Klassen-ORM, keine
Vererbung). Nutzt die bereits vorhandene `DbOrTx`-Naht → Transaktions-Komposition
bleibt erhalten.

```ts
// src/lib/server/repositories/userRepository.ts
import { eq, isNull, and } from 'drizzle-orm';
import { users } from '../db/schema';
import type { DbOrTx } from '../db';

/** Single source of truth für Identitäts-Normalisierung (löst C1). */
export function normalizeEmail(raw: string): string {
	return raw.toLowerCase().trim();
}

export const userRepository = {
	findByEmail(db: DbOrTx, email: string) {
		return db
			.select()
			.from(users)
			.where(eq(users.email, normalizeEmail(email)))
			.limit(1);
	},
	create(db: DbOrTx, input: { email: string; name?: string }) {
		const email = normalizeEmail(input.email);
		return db
			.insert(users)
			.values({ email, name: input.name?.trim() || email.split('@')[0] })
			.returning({ id: users.id, locale: users.locale });
	},
};
```

**Soft-Delete als by-default-Invariante** (löst C2/C3 strukturell): Das
`documentRepository` filtert `deletedAt` **standardmäßig**; wer Gelöschtes braucht,
muss es **explizit** anfordern. So kann ein Reader den Filter nicht mehr „vergessen".

```ts
export const documentRepository = {
	// default: nur lebende Doks + Access-Predicate gekoppelt
	readableBy(db, user, opts: { includeDeleted?: boolean } = {}) {
		const preds = [buildDocumentReadAccessPredicate(user)];
		if (!opts.includeDeleted) preds.push(isNull(documents.deletedAt)); // nie vergessen
		return db
			.select()
			.from(documents)
			.where(and(...preds));
	},
};
```

> **Kritischer Hinweis:** Das ist der einzige Achsen-Befund mit einem _bewiesenen Bug_
> (`backlinks.ts`). Das Repository ist hier kein „nice architecture" sondern eine
> **Bug-Klasse, die strukturell verschwindet.** Höchster Hebel.

---

## 3. Fehler-Taxonomie & Boundary (löst Achse A + H-1/M-1/M-2)

### 3.1 Eine schmale Basis-Hierarchie

```ts
// src/lib/server/errors.ts
export abstract class AppError extends Error {
	abstract readonly kind: 'infrastructure' | 'domain' | 'validation' | 'authz';
	abstract readonly retryable: boolean;
	constructor(
		message: string,
		readonly options?: { cause?: unknown }
	) {
		super(message);
		this.name = new.target.name;
	}
}

export class InfrastructureError extends AppError {
	readonly kind = 'infrastructure';
	readonly retryable = true;
	constructor(
		readonly subsystem: 'db' | 'redis' | 'email' | 'storage' | 'external',
		cause: unknown
	) {
		super(`${subsystem} unavailable`, { cause });
	}
}
export class DomainError extends AppError {
	readonly kind = 'domain';
	readonly retryable = false;
}
export class AuthzError extends AppError {
	readonly kind = 'authz';
	readonly retryable = false;
}
export class ValidationError extends AppError {
	readonly kind = 'validation';
	readonly retryable = false;
}
```

Die **~26 bestehenden Fehlerklassen werden umgehängt** (nicht weggeworfen):
`RegistrationDisabledError extends DomainError`, `AccessDeniedError extends AuthzError`,
`QuotaExceededError extends DomainError`, `WebAuthnStoreUnavailable extends
InfrastructureError('redis')` usw. Mechanische, gut testbare Arbeit.

### 3.2 Genau ein Boundary-Helfer — kein verstreutes `instanceof`

```ts
// src/lib/server/observability/handleAppError.ts
export function handleAppError(err: unknown, ctx: { transaction: string }): never {
	if (err instanceof AppError) {
		if (err.kind === 'infrastructure') {
			getErrorTracker().captureException(err, {
				// ← eskaliert IMMER
				level: 'fatal',
				transaction: ctx.transaction,
				tags: { subsystem: (err as InfrastructureError).subsystem },
			});
			error(503, 'Service temporarily unavailable');
		}
		if (err.kind === 'authz') error(403, 'Forbidden');
		if (err.kind === 'validation') error(422, err.message);
		error(400, err.message); // domain
	}
	// Unbekannt = echter 5xx → an handleError() durchreichen (der trackt + scrubbt)
	throw err;
}
```

Damit ist die Magic-Link-Stelle (H-1) nur noch:

```ts
try {
	await sendMagicLink({ db: locals.db, queue }, { email, locale });
} catch (err) {
	if (err instanceof InfrastructureError) handleAppError(err, { transaction: 'auth.magicLink' });
	// sonst: Enumeration-Schutz wahren, aber error-Level tracken
	getErrorTracker().captureException(err, { level: 'error', transaction: 'auth.magicLink' });
}
return { success: true, email };
```

**Kernregel:** **Infrastruktur-Fehler eskalieren immer zum Tracker** (heute: nur 2
Dateien rufen ihn). Fachfehler werden differenziert gemappt. Kein `catch`, der nur
loggt und weitermacht, bei DB/Redis/Storage.

---

## 4. Use-Case-Konvention (löst Achse B)

Ein Use-Case ist eine Funktion `services/<domain>/<verb>.ts` mit injizierten
Abhängigkeiten (`{ db, queue, clock, ... }`) — testbar ohne HTTP, wiederverwendbar
(Route, Job, CLI, Test). Beispiele aus der Inventur, die einen Use-Case verdienen:

- `services/auth/provisionUserFromOauth.ts` — **ersetzt** den 4× duplizierten
  User-Linking-Code in `auth/{google,microsoft,oidc}/callback` + `saml/acs`.
- `services/auth/sendMagicLink.ts` — Token + Render + Queue (Magic-Link-Beispiel).
- `services/documents/exportDocument.ts` — Conversion + ZIP + Frontmatter raus aus dem Handler.

Die Route schrumpft auf: **Parse → Guard → Rate-Limit → Use-Case → Antwort/Fehler-Mapping.**

---

## 5. Cross-Cutting-Helfer (löst Achse D-Duplikate)

| Duplikat heute                                | Ziel                                                                                                                                    |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `safeParse` + `if (!success) fail(...)` ~145× | `parseBody(schema, request)` / `parseQuery(schema, url)` **überall** statt inkonsistent                                                 |
| Capability + Resource-Check pro Handler neu   | ein `guard(event, { capability, resource })`-Wrapper                                                                                    |
| Audit-Log-`ipAddress`-Block ~40×              | ein `recordAuditEvent(event, action, target)`-Helfer (teilweise vorhanden, ausrollen)                                                   |
| IP-only Rate-Limit auf unauth. Endpunkten     | `accountFirstRateLimit()`-Helfer: Account/Email primär, IP sekundär mit höherer Schwelle + Eskalation (CAPTCHA/PoW) statt harter Sperre |

---

## 6. CI-/Lint-Gates (damit es nicht verrottet — der wichtigste Teil)

Ohne Durchsetzung ist alles oben Makulatur. Konkrete, billig umsetzbare Gates:

1. **Kein `db.*` in der Transport-Schicht.** oxlint/ESLint `no-restricted-syntax` oder
   ein kleines `scripts/check-layering.mjs`, das `src/routes/**` gegen
   `locals.db.(insert|update|delete)` und Drizzle-Imports prüft → Fehler im PR.
2. **Repository-Boundary.** `db.insert/update/delete(<table>)` für Tabellen mit
   Repository darf **nur** im jeweiligen `repositories/<table>.ts` stehen
   (Allow-Liste, wächst mit der Migration).
3. **Soft-Delete-Lint.** Grep-Gate: jeder neue `from(documents)` ohne `deletedAt`
   oder `includeDeleted`/Repository-Aufruf → Warnung mit Review-Pflicht.
4. **Kein nacktes `process.env`** (bereits Projektregel — als Gate verankern).
5. **Infra-`catch` ohne Eskalation.** Heuristik-Gate: `catch` im selben Block wie
   `db.`/`redis.`/`queue` ohne `getErrorTracker()`/`throw` → Review-Flag.

Gates **inkrementell scharf schalten**: erst warnend, dann (nach Migration eines
Bereichs) blockierend für diesen Pfad. So entsteht kein Wall aus Rot.

---

## 7. Migrationspfad (Strangler-Fig, hotspot-first)

| Phase                | Inhalt                                                                                                     | Ergebnis                          |
| -------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------- |
| **0 — Bug-Fixes**    | `backlinks.ts` Soft-Delete + 12 Reader prüfen; Webhook-/backup-Swallow → Eskalation                        | akute Korrektheits-Lücken zu      |
| **1 — Fundament**    | `errors.ts`-Hierarchie, `handleAppError`, `normalizeEmail`; Gate 1 (warnend)                               | Bausteine da, neue Routen sauber  |
| **2 — Pilot**        | `userRepository` + `sendMagicLink`-Use-Case + Login-Route umstellen (das Review-Beispiel als Referenz-PR)  | gelebtes Vorbild, Muster bewiesen |
| **3 — Hotspots**     | `documentRepository` (Soft-Delete by-default), `provisionUserFromOauth`, `api/v1/documents/*` entschlacken | dichteste Cluster entschärft      |
| **4 — Breite**       | restliche 26 Fehlerklassen umhängen; `parseBody`/`guard` ausrollen; Repos für teams/apiKeys/notifications  | flächige Konsolidierung           |
| **5 — Gates scharf** | Layering-/Repo-/Soft-Delete-Gates von warnend auf blockierend                                              | Regression strukturell verhindert |

**Jede Phase ist ein eigener, testbarer PR.** Bestehende Tests müssen grün bleiben
(Refactoring-Regel). Phase 0 zuerst, weil dort echte Bugs sitzen — nicht Phase 1, so
verlockend das Fundament ist.

---

## 8. Kritische Selbsteinschätzung — was hieran scheitern könnte

- **Repository-Drift zurück:** Ohne Gate 2 schreiben Entwickler wieder direkt `db.*`.
  Deshalb ist das Gate Teil der Konvention, nicht optional.
- **Use-Case-Inflation:** Wenn _jeder_ triviale Endpunkt einen Use-Case bekommt,
  haben wir Boilerplate statt Klarheit. Regel: Use-Case **nur** bei
  Mehr-Domänen-Orchestrierung. `tags.create` bleibt direkt.
- **`includeDeleted`-Schlupfloch:** Ein by-default-Filter, den man per Flag umgeht,
  wird ausgehöhlt, wenn das Flag bequemer ist als korrekt. Das Flag muss selten und
  begründungspflichtig sein (Lint-Flag bei Nutzung).
- **Aufwand vs. Nutzen Phase 4:** Das Umhängen aller 26 Fehlerklassen ist viel Arbeit
  für moderaten Gewinn. Ehrliche Option: Phase 4 _opportunistisch_ (beim nächsten
  Anfassen einer Datei), nicht als eigener Sprint.
- **Das Review überzeichnet die Schema-Angst:** Wir bauen Repositories wegen
  _Invarianten_, nicht wegen Schema. Wer sie mit „Schema-Sicherheit" begründet, baut
  am Ende anämische Wrapper — genau der Boilerplate, den wir vermeiden wollen.
