# Umsetzungsplan — Architektur-Härtung Orimora (mit verifizierter Phase 0)

- **Datum:** 2026-06-19
- **Branch:** `dev`
- **Status:** Ausführungsfertiger Plan. Löst die drei Vorgänger-Audits in **eine
  kanonische, abgesicherte Reihenfolge** auf und macht **Phase 0 am Code verifiziert**.
- **Grundlage / Vorgänger:**
    - `audit/2026-06-18-architektur-fehlerbehandlung-audit.md` (Magic-Link-Detail, IDs H-1…L-2)
    - `audit/2026-06-18-antipattern-inventory.md` (codebase-weite Inventur, Achsen A–D)
    - `audit/2026-06-18-architecture-target-pattern.md` (Ziel-Architektur, Phasen-Skizze)
- **Was dieser Plan zusätzlich liefert:** (1) **eine** verbindliche Reihenfolge statt drei
  divergierender; (2) **verifizierte** Phase-0-Befunde inkl. Fehlalarm-Aussortierung,
  konkretem Fix und Failing-Test-First-Spezifikation (TDD-Pflicht aus `CLAUDE.md`); (3) ein
  **vollständig spezifiziertes CI-Gate als Template**; (4) **messbare Definition of Done** je
  Phase; (5) eine **Sicherheits-Checkliste pro PR**.
- **Format:** Severity HIGH/MEDIUM/LOW/INFORMATIONAL, stabile Finding-IDs (im Code per ID
  referenzierbar), konsistent mit `audit/`-Konvention und der Modell-Triage aus `CLAUDE.md`.

---

## 0. Orimora-Kontext & Sicherheitsleitplanken (warum dieser Plan so geschnitten ist)

Jede Maßnahme wird an Orimoras realen Eigenschaften gemessen, nicht an Architektur-Dogma:

1. **Mandantenfähig (Team-Isolation).** Jede Query trägt `teamId` im `WHERE`
   (`services/CLAUDE.md`). Der Plan darf diese Naht nie schwächen — Repositories reichen
   `DbOrTx` + `teamId` weiter, kein team-übergreifendes Lesen.
2. **Broken Access Control / IDOR = #1-Bugklasse** (Root-`CLAUDE.md`, `policies/CLAUDE.md`).
   Zwei Ebenen immer beide: Capability **und** Resource-Permission. Phase 0 fasst genau die
   Lese-Pfade an, die heute am Access-Predicate vorbei oder ohne Soft-Delete-Filter laufen.
3. **Soft-Delete = Papierkorb/Retention, nicht Sichtbarkeit** (DSGVO-Abschnitt). `deletedAt`
   ist „im Papierkorb", **nicht** „weg". Ein Lese-Pfad ohne `deletedAt`-Filter zeigt
   Papierkorb-Inhalte → Funktions- **und** Datenschutz-Defekt. Das ist der Kern von Phase 0.
4. **Fail-closed & Alerting.** Infrastruktur-Fehler (DB/Redis/Storage) müssen **eskalieren**
   (`getErrorTracker()`), nicht still geloggt werden (H-1). Logger redigiert **nicht** → kein
   PII/Secret in den Log-Context (M-7).
5. **Strangler-Fig, kein Big-Bang.** Neue Regel gilt ab sofort für neuen Code; Bestand wird
   hotspot-first nachgezogen. Jede Phase = ein eigener, grüner, testbarer PR.
6. **Konvention ohne Gate verrottet.** Jede neue Invariante bekommt ein CI-Gate (§3), erst
   warnend, dann blockierend.

> **Reasoning-Hinweis (CLAUDE.md):** Phase 0 betrifft Access-Control- und Soft-Delete-
> Invarianten → sicherheitskritisch. Die Befunde unten sind **am Code verifiziert** (Datei +
> Zeile + Urteil), nicht aus den Vorgänger-Audits übernommen.

---

## 1. Kanonische Umsetzungs-Reihenfolge (verbindlich — löst die drei Audits auf)

Die drei Vorgänger-Dokumente nennen leicht abweichende Reihenfolgen (Magic-Link-skopiert vs.
codebase-weit). **Maßgeblich ist ab jetzt diese Liste.** Korrektheits-Bugs zuerst, Fundament
danach, Breite zuletzt.

| Schritt | Phase                    | Inhalt                                                                                                                             | Quelle-IDs     | Aufwand |
| ------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------- |
| **0**   | Bug-Fixes (verifiziert)  | Soft-Delete-Leaks + Fehler-Swallow schließen (§2)                                                                                  | C2, A-H2, A-H4 | S–M     |
| **1**   | Fundament                | `errors.ts`-Hierarchie, `handleAppError`, `normalizeEmail`; Gate-Template (warnend)                                                | M-1, M-2       | M       |
| **2**   | Pilot                    | `userRepository` + `sendMagicLink`-Use-Case + Login-Route als Referenz-PR; H-1 schließen                                           | H-1, M-3, M-4  | M       |
| **3**   | Hotspots                 | `documentRepository` (Soft-Delete by-default, löst C2/C3 strukturell), `provisionUserFromOauth`, `api/v1/documents/*` entschlacken | C3, M-3, M-4   | M–L     |
| **4**   | Breite (opportunistisch) | restliche ~26 Fehlerklassen umhängen, `parseBody`/`guard` ausrollen, Repos teams/apiKeys/notifications                             | M-1, M-2, D    | L       |
| **5**   | Gates scharf             | Layering-/Repo-/Soft-Delete-Gates von warnend → blockierend                                                                        | §3             | S       |
| **6**   | Rate-Limit               | Account-primäre Buckets auf unauth. Endpunkten; `.env.example` um `ADDRESS_HEADER`/`XFF_DEPTH`                                     | M-5, L-3       | M       |

**Abhängigkeiten:** 1 → 2 → 3 (Fundament vor Pilot vor Hotspots). Phase 0 ist
**unabhängig** und geht zuerst (echte Bugs). Phase 5 setzt voraus, dass der jeweilige Pfad
migriert ist. Phase 6 hängt nur an der trivialen `.env.example`-Ergänzung.

---

## 2. Phase 0 — VERIFIZIERT (am Code, 2026-06-19)

### 2.1 Soft-Delete-Leak (C2) — verifizierte Urteile

**Wurzelursache (struktureller Befund, verifiziert):** Weder
`buildDocumentReadAccessPredicate` (`access-control.ts:533-572`) noch
`resolveDocumentReadFilter` (`:582-589`) enthält einen `deletedAt`-Filter — und letzterer gibt
für System-Admins/keinen Actor `undefined` zurück. **Soft-Delete muss daher heute von jedem
Caller separat angehängt werden** (= C3, die Doppel-Streuung). Das **kanonische korrekte
Muster** lebt in `services/documents.ts:107-113`: ein `conditions`-Array, das
`isNull(documents.deletedAt)` (+ `archivedAt`) **neben** `accessPredicate` pusht. Jeder Reader,
der das nicht tut, ist verdächtig.

| ID       | Ort                                                                                                         | Urteil              | Severity | Begründung                                                                                                                                                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------- | ------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P0-1** | `services/backlinks.ts:84-100` `getBacklinks`                                                               | **REAL**            | **HIGH** | Kein `isNull(documents.deletedAt)`. Soft-gelöschte Quell-Dokumente erscheinen im Backlinks-Panel (Titel + Emoji) — Papierkorb-Inhalt sichtbar. Headline-Bug.                                                                                          |
| **P0-2** | `services/backlinks.ts:51-54` `updateDocumentLinks`                                                         | **REAL**            | MEDIUM   | Target-Validierung filtert nur `eq(teamId)` → legt `documentLinks`-Zeilen auf soft-gelöschte Targets an; speist P0-1.                                                                                                                                 |
| **P0-3** | `collaboration/hocuspocus.ts` (content-load)                                                                | **REAL**            | MEDIUM   | `select content … where id` ohne `deletedAt` → kollaborativer Editor lädt Inhalt eines Papierkorb-Dokuments (z. B. via stale Tab/Link).                                                                                                               |
| **P0-4** | `services/notify.ts` (2 Reads)                                                                              | **REAL (gering)**   | LOW      | `select … where id+teamId` ohne `deletedAt` → Benachrichtigungen referenzieren ggf. ein Papierkorb-Dokument (Titel im Notification-Text).                                                                                                             |
| **P0-5** | `routes/api/documents.convertToTemplate/+server.ts:22`                                                      | **REAL (gering)**   | LOW      | Liest Doc ohne `deletedAt` → ein Papierkorb-Dokument lässt sich in eine Vorlage „wiederbeleben".                                                                                                                                                      |
| —        | `services/notifications.ts` (orphan-cleanup)                                                                | **BY-DESIGN**       | —        | `notExists(from documents where id=…)` ist Orphan-Erkennung; soft-gelöscht ≠ hart gelöscht. Filter hier wäre **falsch**. Kein Befund.                                                                                                                 |
| —        | `services/tag-filter.ts`                                                                                    | **FEHLALARM**       | —        | `from(documents)` steht nur im Doc-Kommentar; `buildAllTagsPredicate` ANDs neben dem Access-Predicate, führt selbst keine Query aus.                                                                                                                  |
| —        | `api-key-access.ts` · `apiKeys.setDocumentOverride:32` · `ai.images.generate:106` · `attachments.upload:65` | **BY-DESIGN**       | —        | Alle vier sind reine **Team-Validierungs-Reads** (`select id where id+teamId limit 1`) als Autorisierungs-Gate vor einer Aktion. Kein Read-Leak (Kommentar in `api-key-access.ts` bestätigt: „no read-leak"). Soft-Delete-Filter optional/irrelevant. |
| —        | `subscribers/git-mirror-folder.subscriber.ts:20`                                                            | **LOW / FEHLALARM** | —        | Läuft nur auf `document.published`; liest `collectionId`. Praktisch event-gated. Optional härtbar, kein akuter Bug.                                                                                                                                   |

**Ergebnis:** Von 13 ursprünglichen Verdachtsstellen sind **5 real** (1× HIGH, 1× MEDIUM,
1× MEDIUM, 2× LOW), **8 sind Fehlalarme/by-design**. Die im Inventar als „separates
Folge-Ticket" vertagte Einzelverifikation ist damit **erledigt**.

> **Umsetzungsstand 2026-06-19:** P0-1…P0-5 **erledigt** (alle TDD: rot → Fix → grün).
> P0-1/P0-2 `backlinks.ts` · P0-3 `hocuspocus.ts` (`loadCollabInitialState` extrahiert, Guard
> vor Cache **und** Fallback) · P0-4 `notify.ts` (beide Reads) · P0-5 `convertToTemplate`.
> Gate 1 (oxlint/prettier) je grün; svelte-check 0 Fehler.

#### Fix-Spezifikation (P0-1 … P0-5)

Konsistent zum kanonischen Muster — `isNull(documents.deletedAt)` in die `WHERE`-Klausel,
nicht nachträglich im Code filtern:

- **P0-1** `getBacklinks` — `and(…, isNull(documents.deletedAt), accessFilter)` ergänzen
  (Import `isNull` ist in `backlinks.ts` noch nicht vorhanden → ergänzen).
- **P0-2** `updateDocumentLinks` — Target-Validierung:
  `where(and(eq(documents.teamId, teamId), isNull(documents.deletedAt)))`.
- **P0-3** `hocuspocus.ts` — content-load-Query um `isNull(documents.deletedAt)` ergänzen;
  fehlende State **und** gelöschtes Doc → `return null` (kein Editor-Load).
- **P0-4** `notify.ts` — beide Reads: `isNull(documents.deletedAt)`; `if (!doc) return;`
  greift dann automatisch (keine Notification über Papierkorb-Doc).
- **P0-5** `convertToTemplate` — `isNull(documents.deletedAt)` in die Query; `if (!doc)
return fail('Document not found', 404)` bleibt.

> **Strukturelle Auflösung in Phase 3:** P0-1…P0-5 sind taktische Einzelfixes. Das
> `documentRepository.readableBy()` mit **Soft-Delete by-default** (Ziel-Pattern §2) lässt die
> Bug-Klasse strukturell verschwinden — und C3 (Predicate ohne `deletedAt`) gleich mit. Phase 0
> stopft das Loch, Phase 3 verschweißt es.

#### Failing-Test-First (TDD-Pflicht, `CLAUDE.md`: „Bugfix = erst Failing Test, dann Fix")

Mindest-Spezifikation pro realem Befund (neben Quellcode, `*.test.ts`):

- **`backlinks.test.ts`** (P0-1/P0-2):
    - `it('should not return soft-deleted source documents in backlinks')` — Arrange: Doc A
      verlinkt Doc B; A soft-löschen (`deletedAt` setzen). Act: `getBacklinks(db, B)`. Assert:
      `[]` (A nicht enthalten). **Muss vor dem Fix rot sein.**
    - `it('should not create links to soft-deleted target documents')` — Arrange: Target
      soft-gelöscht. Act: `updateDocumentLinks`. Assert: keine `documentLinks`-Zeile.
- **`notify.test.ts`** (P0-4): `it('should not notify for a soft-deleted document')`.
- **`convertToTemplate`** (P0-5): Integrationstest `it('should 404 when converting a
soft-deleted document to a template')`.
- **`hocuspocus`** (P0-3): Unit-Test am content-load-Helper
  `it('should return null for a soft-deleted document')`.

### 2.2 Fehler-Swallow (Achse A) — verifizierte Urteile

| ID       | Ort                                                        | Urteil            | Severity | Begründung                                                                                                                                                                                                                                                                                                                 |
| -------- | ---------------------------------------------------------- | ----------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P0-6** | `queues/index.ts` Webhook-Delivery-Records (create/update) | **REAL**          | MEDIUM   | `logger.error` ohne `getErrorTracker()`. Die Zustellung selbst wirft weiter (`throw … Webhook delivery failed`, Zeile ~48) → Retry bleibt. **Verloren** geht der DB-Audit-Record + jegliches Alerting bei DB-Störung. (Inventar-Formulierung „Delivery still verloren" ist zu stark; präzise: Record + Eskalation fehlen.) |
| **P0-7** | `services/backup.ts:104` `loadMetadata`                    | **REAL (gering)** | LOW–MED  | `catch {}` → korrupte/unlesbare `metadata.json` wird als „noch nie ein Backup" (`{lastRun:null, history:[]}`) gelesen. Folge: Retention/History-Logik verliert den Faden. (Inventar „Datenverlust bei **Restore**" ist überzeichnet — es ist Metadaten-/History-Verlust, nicht der Dump selbst.)                           |
| —        | `services/backup.ts:156` (URL-Parse)                       | **BY-DESIGN**     | —        | Best-effort-Passwort-Strip; bei unparsebarer URL Fallback auf Raw-URL. Akzeptabel (optional `logger.warn`).                                                                                                                                                                                                                |
| —        | `services/backup.ts:460` (`readdir`)                       | **BY-DESIGN**     | —        | Fehlendes Backup-Verzeichnis → `return 0` (nichts zu prunen). Korrekt.                                                                                                                                                                                                                                                     |

**Ergebnis:** 2 von 4 real (1× MEDIUM, 1× LOW–MED); 2 by-design. Die Inventur hat hier in
zwei Punkten überzeichnet — siehe §6.

#### Fix-Spezifikation (P0-6 / P0-7)

- **P0-6** — In beiden Webhook-Record-`catch` zusätzlich
  `getErrorTracker().captureException(err, { level: 'error', transaction: 'webhook.delivery',
tags: { subsystem: 'db' } })`. Kein PII (nur `webhookId`/`deliveryId`, keine Bodies/Secrets —
  M-7). Antizipiert die Phase-1-`InfrastructureError`-Klasse; bis dahin direkter Tracker-Aufruf.
- **P0-7** — `catch (err)` statt `catch {}`; `logger.warn('Backup metadata unreadable, treating
as empty', { error: err })` + `getErrorTracker().captureMessage(...)` auf `warning`-Level.
  Verhalten (leeres Default) bleibt, aber der Zustand ist **sichtbar**.
- Tests: `webhooks`/`queues`-Integrationstest „tracker is called on delivery-record DB failure";
  `backup.test.ts` „logs and reports on corrupt metadata file (does not silently reset)".

### 2.3 Definition of Done — Phase 0 (messbar, prüfbar)

- [ ] P0-1…P0-7 gefixt; **je realem Befund** ein zuvor-roter, jetzt-grüner Test.
- [ ] `rg "from\(documents\)" src` → jeder Treffer entweder mit `deletedAt`/`includeDeleted`
      **oder** in der by-design-Liste oben dokumentiert (kein neuer ungefilterter Reader).
- [ ] Webhook-/Backup-`catch` rufen den Error-Tracker; **kein PII** im Context (Diff-Review).
- [ ] `yarn test` grün; Coverage `$lib/server/` **nicht gesunken** (≥80 %).
- [ ] `oxlint`/`prettier`/`svelte-check` grün (Gate 1).
- [ ] Ein PR pro logischer Einheit (P0-1/2 Backlinks · P0-3 Hocuspocus · P0-4/5 Notify+Template
      · P0-6/7 Infra-Eskalation), Conventional-Commit `fix:` mit ID im Body.
- [ ] Security-Label gesetzt (Access-Control/Soft-Delete = `policies`-relevant), zweiter Review.

---

## 3. CI-Gate als Template (vollständig spezifiziert — der Anti-Verrottungs-Mechanismus)

Ein Gate komplett ausspezifiziert; die übrigen aus §6 der Ziel-Architektur folgen demselben
Schema. **Soft-Delete-Reader-Gate** (`scripts/check-soft-delete-readers.mjs`):

- **Erkennung:** alle `from(documents)` / `FROM documents` in `src/lib/server/**` und
  `src/routes/**` (Tests ausgenommen).
- **Pass-Bedingung je Treffer (eine genügt):** im selben Statement steht `deletedAt`
  **oder** `includeDeleted` **oder** der Aufruf geht über `documentRepository.*` **oder** die
  Datei:Zeile steht auf der **Allow-Liste** (`scripts/soft-delete-allowlist.json`, mit
  Begründung — initial befüllt aus der by-design-Liste in §2.1).
- **Ausgabe:** Verstoß → Datei:Zeile + „add isNull(documents.deletedAt) or justify in
  allowlist". **Exit-Code:** Phase 0–4 = `0` + Warnung (nicht blockierend); ab Phase 5 = `1`
  (blockierend).
- **CI-Verdrahtung:** neuer Step im `lint`-Job (`.github/workflows/*`):
  `node scripts/check-soft-delete-readers.mjs`. Lokal als `lint-staged`-Eintrag auf
  `*.ts` ergänzbar.
- **False-Positive-Strategie:** ausschließlich über die versionierte Allow-Liste (jeder Eintrag
  reviewbar/begründet), nie über stilles Pattern-Aufweichen.

Analog (Schema identisch, nur Muster/Allow-Liste anders): **Layering-Gate** (`locals.db.(insert|
update|delete)` in `src/routes/**` verboten), **Repository-Boundary-Gate** (Writes einer
Repository-Tabelle nur in `repositories/<table>.ts`), **Infra-catch-Gate** (`catch` neben
`db.`/`redis.`/`queue` ohne `getErrorTracker()`/`throw` → Review-Flag).

---

## 4. Phasen 1–6 — mit Definition of Done je Phase

**Phase 1 — Fundament.** `errors.ts` (`AppError`-Basis + `kind`/`retryable` +
`InfrastructureError`/`DomainError`/`AuthzError`/`ValidationError`), `handleAppError`-Boundary,
zentraler `normalizeEmail`, Soft-Delete-Gate (warnend).
_DoD:_ neue Module ≥80 % Coverage · `handleAppError`-Unit-Tests (jede `kind`→Status) ·
Tracker-Eskalation bei `infrastructure` getestet · bestehende Tests grün · keine Verhaltensänderung.

> **Umsetzungsstand 2026-06-19:** Phase 1 **erledigt** (additiv, keine Verhaltensänderung am
> Bestand). `src/lib/server/errors.ts` (7 Tests) · `observability/handleAppError.ts` (5 Tests,
> jede `kind`→Status + Infra-`fatal`-Eskalation + Rethrow für Nicht-`AppError`) ·
> `utils/normalize-email.ts` (5 Tests) · `scripts/check-soft-delete-readers.mjs` +
> `soft-delete-allowlist.json`, in `yarn lint` verdrahtet (Warn-Modus, exit 0). svelte-check
> 0 Fehler. **Bewusst NICHT in Phase 1:** Rehoming der ~26 Fehlerklassen (Phase 4) und Wiring
> von `handleAppError` in Routen (Phase 2, am Magic-Link).
>
> **Gate-Triage-Ergebnis:** nach Phase 0 meldet das Gate **0** ungefilterte Reader; 9 Dateien
> allow-gelistet. Davon 2 über die Phase-0-Liste hinaus, jeweils by-design begründet:
> `access-control.ts` (Permission-Layer ist lifecycle-agnostisch — C3, Phase 3) und
> `uploads/attachments/[teamId]/[filename]` (permission-geprüfte **Retrieval**-Fläche, kein
> Discovery-Surface). `search.ts` filtert korrekt (`deleted_at IS NULL`, raw SQL).

**Phase 2 — Pilot (Referenz-PR am Review-Beispiel).** `userRepository` (+ `normalizeEmail` als
Single Source), `sendMagicLink`-Use-Case, Login-Route auf Parse→Guard→Rate-Limit→Use-Case→
Mapping reduziert; **H-1 geschlossen** (Infra-Fehler eskaliert, Enumeration-Schutz gewahrt).
_DoD:_ `sendMagicLink` ohne HTTP testbar · Test „DB-Ausfall → Tracker `fatal`, kein falsches
`success` bei Infra" · `recordAuthAttempt('magic_link', …)` ergänzt (L-1) · E-Mail-Norm an den
Login-Pfaden nur noch via Helper.

> **Umsetzungsstand 2026-06-19:** Phase 2 **erledigt**, **H-1/M-3/M-4/C1/L-1 geschlossen**.
> `services/auth/sendMagicLink.ts` (Use-Case, klassifiziert DB-/Redis-Fehler als
> `InfrastructureError`; 3 Tests) · Login-`magicLink`-Action nutzt den Use-Case + verzweigt:
> Infra → `getErrorTracker(fatal)` + `fail(503)` (kein vorgetäuschtes `success`), Nicht-Infra →
> `error`-Level + Enumeration-Schutz; `recordAuthAttempt('magic_link', …)` ergänzt (2 Action-
> Tests, Rate-Limit-Seam gemockt) · `repositories/userRepository.ts` (`findByEmail`/`create`
> über `normalizeEmail`; 3 Tests) · `magic-link.ts` (`createMagicLink` + `findOrCreateUser`)
> nutzt jetzt `normalizeEmail` + `userRepository` — verhaltensgleich, 13 magic-link-Tests grün.
> svelte-check 0 Fehler. **Bewusst:** `handleAppError` (throws `error()`) passt zu API-Routen
> (Phase 3); die Form-Action nutzt `fail()` direkt — die Infra-Eskalations-Logik ist identisch.

**Phase 3 — Hotspots.** `documentRepository.readableBy()` mit **Soft-Delete by-default**
(löst C2/C3 strukturell; P0-1…P0-5-Reader darauf umstellen), `provisionUserFromOauth`
(ersetzt 4× duplizierten OAuth/SAML-Linking-Code), `api/v1/documents/*` entschlacken.
_DoD:_ `includeDeleted` nur mit Begründung (Lint-Flag) · OAuth/SAML-Callbacks rufen **einen**
Use-Case · Backlinks/Hocuspocus/Notify nutzen das Repository (Phase-0-Einzelfixes werden
abgelöst, Tests bleiben grün) · Access-Predicate + Soft-Delete in **einer** Funktion gekoppelt.

> **Umsetzungsstand 2026-06-19 (Teil-Phase 3, nach Wert/Risiko priorisiert):**
> **`provisionSsoUser` erledigt** (tests-first, der Sicherheits-Kern). Bei der Verifikation
> zeigte sich, dass die 4 Callbacks **zwei Paare** sind, nicht „4× identisch": social
> (google/microsoft, kein Team) und enterprise (oidc/saml, JIT-Bind + **A3-H-1
> Cross-Tenant-Takeover-Guard**). Letzterer hatte **keine Testabdeckung** → erst 5
> Characterization-/Sicherheitstests (`services/auth/provisionSsoUser.test.ts`, inkl. „REFUSES
> a user from another team"), dann extrahiert. OIDC + SAML rufen jetzt **einen** Use-Case;
> Verweigerung als typisierter `CrossTenantAccountError` → identischer
> `account_team_mismatch`-Redirect. `and/eq/isNull/users`-Importe in beiden Callbacks entfernt.
> oxlint/svelte-check 0 · 34 Auth-Tests grün.
>
> **`documentRepository` herabgestuft/vertagt:** Grenznutzen niedrig — externe Reader sind nach
> Phase 0 korrekt, das Phase-1-Soft-Delete-Gate verhindert neue. Ein Voll-Repository, das
> korrekte Reads nur durchreicht, wäre die in §0.1 abgelehnte anämische Boilerplate. C2/C3 sind
> durch Phase-0-Fixes + Gate praktisch abgedeckt; ein leichter C3-Helper bleibt optional.
> **`api/v1/documents/*`-Entschlackung:** offen (Lesbarkeit, niedrige Priorität).

**Phase 4 — Breite (opportunistisch).** Restliche ~26 Fehlerklassen beim Anfassen umhängen,
`parseBody`/`parseQuery`/`guard` konsequent, Repos für teams/apiKeys/notifications.
_DoD:_ keine neuen `instanceof`-Kaskaden in Routen · pro berührter Datei Fehlerklassen migriert.
_(Ehrlich: kein eigener Sprint — beim nächsten Anfassen, §8 Ziel-Architektur.)_

**Phase 5 — Gates scharf.** Soft-Delete-/Layering-/Repo-Gates warn→block für migrierte Pfade.
_DoD:_ je Gate `exit 1` aktiv · ein bewusster Verstoß im CI rot gestellt (Gate-Test).

> **Umsetzungsstand 2026-06-19:** **Soft-Delete-Gate scharf geschaltet** — der Reader-Pfad ist
> vollständig migriert (Phase 0 + Allowlist → 0 Violations), also blockiert das Gate jetzt
> (`exit 1` bei neuem ungefiltertem Reader **oder** veralteter Allowlist-Zeile). Scanner in eine
> testbare `scanSoftDeleteReaders()`-Funktion extrahiert (CLI-Guard via `import.meta.url`) +
> 3 Gate-Tests (`src/tests/check-soft-delete-readers.test.ts`: Verstoß wird geflaggt,
> camelCase/raw-SQL/Test-Dateien nicht, stale-Allowlist erkannt). CI-grün (aktuell 0 Violations).
> **Layering-/Repo-Gates bleiben offen** — ihre Pfade sind noch nicht migriert (hängen an dem
> vertagten `documentRepository`/Transport-Layering), daher hier noch nichts scharfzuschalten.

**Phase 6 — Rate-Limit & Config.** Account-primäre Buckets auf unauth. Endpunkten (M-5),
`.env.example` + Deployment-Doku um `ADDRESS_HEADER`/`XFF_DEPTH` (L-3, trivial).
_DoD:_ `sso-discover`/Passkey-Routen mit Account-/Eskalations-Dimension · IP nur sekundär mit
höherer Schwelle · `.env.example` kommentiert.

> **Umsetzungsstand 2026-06-19:** **L-3 erledigt** — `.env.example` dokumentiert jetzt
> `ADDRESS_HEADER`/`XFF_DEPTH` (kommentierter Trusted-Proxy-Block). Das `lint:env`-Gate prüft
> nur `config.ts`-Keys (diese werden in `server.js` via `process.env` gelesen) → unberührt.
>
> **M-5 — actionable Teil erledigt (2026-06-19):** `sso-discover` (das namentlich genannte
> reine-IP-Beispiel, vorher 10/min IP-only) ist jetzt **Account-primär**: E-Mail-Bucket (5/min)
> als Primärschlüssel + IP nur als **grober DoS-Guard (30/min)**, beide fail-closed, IP-Check
> wird bei E-Mail-Block übersprungen. Mindert den CGNAT-Lockout (eine NAT sperrt nicht mehr ein
> ganzes Büro aus), per-Identität-Schutz bleibt; Discovery verrät keine Account-Existenz → sicher.
> Test deckt den E-Mail-Primär-Pfad ab. **Übrige IP-Buckets — bewusst belassen:** `magic-link`
> ist bereits IP+Email; `verify:ip:` ist Token-Brute-Force (IP korrekt); OAuth/SSO-Init steht
> schon bei coarse 30/min (CGNAT-tolerant). **Offen (eigenes Projekt, neue Infra):** PoW/CAPTCHA-
> Eskalation für die identitätslosen Endpunkte (`passkey:authenticate`, `oauth/token`,
> `oauth/register`) statt harter IP-Sperre — siehe Backlog §8.

---

## 5. Sicherheits-Checkliste pro PR (Phase 0 ff.)

- [ ] **Team-Isolation:** jede neue/geänderte Query hat `teamId` im `WHERE`.
- [ ] **Zwei ACL-Ebenen:** Capability **und** Resource-Permission (kein `can()` allein).
- [ ] **Soft-Delete:** lesender Pfad filtert `deletedAt` oder steht begründet in der Allow-Liste.
- [ ] **Fail-closed & Eskalation:** Infra-Fehler → `getErrorTracker()`, nicht nur `logger`.
- [ ] **Kein PII/Secret** im Log-/Tracker-Context (IDs/Hashes statt Klartext — M-7).
- [ ] **Enumeration-Schutz** bei Auth-Pfaden gewahrt (kein „existiert/existiert nicht"-Signal).
- [ ] **Failing-Test-First** bei Bugfix; Coverage `$lib/server/` ≥80 % nicht gesunken.
- [ ] **Kein `db.*` im Route-Handler** (ab Phase 3 für migrierte Pfade Gate-geprüft).

---

## 6. Korrekturen an den Vorgänger-Audits (Transparenz)

Die Verifikation hat zwei Überzeichnungen der Inventur präzisiert (keine Erfindungen, nur
Schärfung):

1. **`backup.ts` „Datenverlust-Risiko bei Restore" (A-Hotspot 4)** → tatsächlich nur **ein**
   echter Swallow (`:104`, Metadaten-/History-Verlust, LOW–MED). `:156` und `:460` sind
   by-design. Der Dump selbst ist nicht betroffen.
2. **Webhook „Delivery-Records gehen still verloren" (A-Hotspot 2)** → die Zustellung **wirft
   weiter** (Retry bleibt). Verloren gehen der DB-**Record** und das **Alerting** (MEDIUM), nicht
   die Zustellung.
3. **Soft-Delete-Verdachtskandidaten (C2)** → von 13 sind **5 real, 8 Fehlalarme/by-design**
   (§2.1). H-2 bleibt wie im Vorgänger-Audit korrekt auf LOW (Config existiert; nur
   `.env.example` offen → Phase 6).

---

## 6a. NEUER BEFUND (entdeckt bei P0-4): Enum-Drift durch `ALTER TYPE … ADD VALUE` im Migration-Runner

**Severity: LOW (Prod verifiziert gesund; Dev-DB-Drift + latenter Repair-Pfad-Stolperstein).**
Ursprünglich MEDIUM/„potenziell HIGH" — **am 2026-06-19 in Prod widerlegt:** die Prod-DB
(`orimora-db`) enthält **alle 12** Enum-Werte inkl. der 5 kritischen (`comment_new`,
`comment_reply`, `badge_earned`, `level_up`, `streak_milestone`). Kommentar-/Gamification-
Notifications funktionieren live. Bestätigt die Hypothese: frisch top-to-bottom migrierte DBs
(Fast-Path, ein `BEGIN` pro Migration, PG16) sind gesund; der Drift trifft nur **Bestands-DBs**,
die `0036` über den Savepoint-Fallback durchliefen (wie die lokale Dev-DB). Entdeckt, weil beim
P0-4-Test jeder Insert mit `invalid input value for enum notification_type: "comment_new"`
(22P02) scheiterte.

**Verifizierte Fakten:**

- Migration `0036_brainy_yellowjacket.sql` fügt 5 Enum-Werte via `ALTER TYPE "notification_type"
ADD VALUE …` hinzu: `comment_new`, `comment_reply`, `badge_earned`, `level_up`,
  `streak_milestone`.
- In der Dev/Test-DB (`localhost:5433`) galt `0036` als **applied**, die 5 Werte **fehlten**
  aber komplett (live nur 7 von 12 Enum-Werten).
- Der Runner (`run-migrations.mjs`) führt Statements in `sql.begin()` (Transaktion, Z. 318)
  bzw. im Fallback per **SAVEPOINT je Statement** (Z. 364–367) aus. `ALTER TYPE … ADD VALUE`
  ist in einer **Subtransaktion/Savepoint nicht erlaubt** → schlägt fehl bzw. greift nicht,
  während die Migration trotzdem als applied gestempelt wird.

**Auswirkung:** In jeder DB, die diesen Pfad durchlief, scheitern **Kommentar-** und
**Gamification-Notifications** (`comment_new`/`comment_reply`/`badge_earned`/`level_up`/
`streak_milestone`) beim Insert — und vergiften die laufende Transaktion. Auf einer **frischen**
DB (Fast-Path: ein `BEGIN` pro Migration, PG16 erlaubt `ADD VALUE` in einer Top-Level-
Transaktion) läuft es durch — daher primär ein **Repair-/Bestands-DB-Risiko**.

**Sofortmaßnahme (erledigt):** Test-DB-Enum manuell repariert (`ADD VALUE IF NOT EXISTS` für
die 5 Werte, außerhalb einer Transaktion). Dadurch konnte P0-4 überhaupt verifiziert werden.

**Empfehlung (offen, eigenes Ticket):**

1. **Prod-DB verifizieren:** `orimora-db` ist `is_public: false` (Coolify-internes Netz) und das
   Coolify-MCP kann **kein SQL** ausführen → der Check muss **im Container** laufen. In der
   Coolify-UI → `orimora-db` → Terminal (oder `docker exec` auf dem Server):
   `sh
    PGPASSWORD="$POSTGRES_PASSWORD" psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -t -c \
      "SELECT enumlabel FROM pg_enum e JOIN pg_type t ON e.enumtypid=t.oid \
       WHERE t.typname='notification_type' ORDER BY 1;"
    `
   **Gesund** = 12 Werte inkl. `comment_new, comment_reply, badge_earned, level_up,
streak_milestone`. **Defekt** = diese 5 fehlen → Kommentar-/Gamification-Notifications live
   kaputt (HIGH). Hinweis: frisch top-to-bottom migrierte DBs (Fast-Path, PG16) sind
   wahrscheinlich gesund; Drift trifft v. a. Bestands-DBs.
2. **Falls defekt — Repair-Migration** (eigene Datei, da `ADD VALUE` nicht in TX läuft;
   `IF NOT EXISTS` ist idempotent):
    ```sql
    ALTER TYPE "public"."notification_type" ADD VALUE IF NOT EXISTS 'comment_new';
    -- … comment_reply, badge_earned, level_up, streak_milestone
    ```
3. **Runner härten:** `ALTER TYPE … ADD VALUE`-Statements **außerhalb** von Transaktion/Savepoint
   ausführen (Sonderpfad), oder auf `ADD VALUE IF NOT EXISTS` + autocommit umstellen.
4. **Gate:** Migrationen mit `ADD VALUE` im Lint markieren/sondergehandelt.

> **Status 2026-06-19:** Test-/Dev-DB repariert. **Prod verifiziert gesund** (alle 12 Enum-Werte
> vorhanden) — keine Repair-Migration für Prod nötig. Offen bleibt nur die **präventive**
> Runner-Härtung (Punkt 3) + Gate (Punkt 4), damit ein künftiger Savepoint-Fallback-Repair den
> Fehler nicht erneut still erzeugt.

---

## 6b. Learnings (2026-06-19, nach dem Reviewer-Feedback)

> **⚠️ Teilweise überholt durch §9 (Nachtrag, später am 2026-06-19).** Dieser Abschnitt
> wurde **mitten** im Sprint geschrieben. Drei Aussagen unten waren zu defensiv und sind in
> §9 **revidiert + umgesetzt** worden — sie sind unten inline markiert (`→ §9`). Die
> mittsessions-Haltung bleibt **bewusst** stehen, weil ihr Kippen selbst die Kernlehre ist
> (Learning #2). Maßgeblich für den Endstand ist **§9**.

Ehrliche Lehren aus diesem Sprint — inkl. eigener Fehler:

1. **Fundament ≠ Adoption.** Wir bauten `errors.ts`/`handleAppError`/`userRepository`/Gates früh,
   aber die Adoption blieb zurück: `handleAppError` hatte **0 echte Aufrufer**, die Taxonomie
   **1/26**, `userRepository` wurde von ~13 Dateien umgangen. Ein Pattern zählt erst, wenn es
   **adoptiert und erzwungen** ist. Konsequenz: Gate **mit** der Migration ausrollen, nicht davor.
2. **„Anämische Boilerplate" kann eine Ausrede sein.** Meine `documentRepository`-Vertagung
   verwechselte die enge Soft-Delete-_Read_-Invariante (gefixt) mit dem eigentlichen Treiber des
   Reviewers: **Schema-Blast-Radius auf der Write-Seite**. Erst den realen Treiber eines Reviews
   herausarbeiten, dann den Wert einer Abstraktion bewerten.
3. **Negativ-Befunde brauchen den breiten Sweep.** Ich behauptete „0 direkte Route-Writes" aus
   einem zu engen `grep` — real waren es **11 Writes in 6 Dateien**. Exakt dieselbe Lehre wie die
   H-2-Revision im Vor-Audit; sie ist **wiederholt aufgetreten**. Vor einer „ist sauber"-Aussage:
   mehrere Suchvarianten (camelCase/snake_case, `locals.db`/`db`/`tx`).
4. **Gates schalten Migrationen scharf.** Warn→Block erst, wenn der Pfad sauber ist — dann
   verhindert das Gate Regression **dauerhaft** (Soft-Delete- und Layering-Gate jetzt blockierend).
5. **Tests-first bei sensiblen Refactors.** `provisionSsoUser` (A3-H-1) und `provisionTeamForOwner`
   (Onboarding) hatten **keine** Abdeckung. Characterization-Tests **vor** der Extraktion sind das
   Netz; Multi-Write-Provisionierung gehört in **eine Transaktion** (genau die „keine Seiteneffekte
   bei Teilfehler"-Anforderung des Reviewers).
6. **Routen sind Transport.** Read-merge-write, Multi-Table-Provisionierung und Identity-Linking
   gehören in Services/Use-Cases; der Handler ist `parse → guard → use-case → map`.

> **Umsetzungsstand 2026-06-19 (Route-Layer + Phase-5-Layering):** Alle **6 Routen mit direkten
> DB-Writes** entkoppelt (teams.updatePreferences, apiKeys.setRestrictedMode,
> documents.convertToTemplate, ai.images.generate, settings/team ×3, onboarding) → Writes in
> Services/Use-Cases (`updateTeamPreferences`, `setTeamMfaEnforcement`, `setApiKeyRestrictedMode`,
> `convertDocumentToTemplate`, `createAttachmentRecord`, `createCollection`/`updateTeam`,
> `provisionTeamForOwner` **transaktional**). **0 direkte Route-Writes** verbleiben; **Layering-Gate
> scharf** (`lint:layering`). Je Use-Case Tests; svelte-check 0.
>
> **`users`-Write-Zentralisierung — bewusst invariantengetrieben, nicht anämisch (C1 erledigt):**
> **→ §9: REVIDIERT + UMGESETZT.** Die hier vertretene Haltung („durch ein dünnes Repository zu
> zwingen wäre anämische Boilerplate, sie bleiben in ihren Services") war zu defensiv. In §9 sind
> **alle** `users`-Writes (12 Dateien) durch `userRepository` geführt — mit **semantischen +
> generischen** Methoden (kein anämischer Setter-Wall) und einem **blockierenden Gate**. Der
> Reviewer-Treiber war der Schema-Blast-Radius, nicht die Methodenform. Der C1-Teil unten bleibt
> korrekt und gilt weiter.
>
> Die 14 `users`-Schreib-Dateien sind **heterogen**; viele sind kohärente Domänen-Operationen
> (Anonymisierung in `account-deletion`, XP/Opt-out in `gamification`, Quota-Counter, Avatar,
> SCIM-Provisionierung). ~~Diese durch ein dünnes Repository zu zwingen wäre die in §0.1 abgelehnte
> anämische Boilerplate~~ (→ §9 widerlegt: semantische Methoden lösen genau das). Der
> **tatsächlich zentralisierbare Schema-/Invarianten-Kern ist die E-Mail-Identitäts-Normalisierung
> (C1)**: alle 8 E-Mail-Write/Lookup-Sites laufen jetzt über den Phase-1-`normalizeEmail`-Helper
> (`log-pii`, `scim/mapEmail` **inkl. behobener Trim-Drift**, `email-change`, `invitations`,
> `webauthn`, `onboarding`-Invites, `invitations.create`, `users.requestEmailChange`). Damit ist
> das Phase-1-Fundament endlich adoptiert (Learning #1). Nicht-E-Mail-`.toLowerCase().trim()`
> (Domains/Tags/Login-Zod-Schema) bleiben — andere Invariante.
>
> **Fehler-Taxonomie-Rollout (Kern erledigt):** 9 Kern-Fehlerklassen unter die Taxonomie gehängt
> (`RegistrationDisabledError`/`LastAdminError`/`QuotaExceededError`/`InvitationDomainError`/
> `InviteAccountConflictError` → `DomainError`; `MalformedCursorError`/`AttachmentValidationError`
> → `ValidationError`; `WebAuthnStoreUnavailable` → `InfrastructureError`; `AccessDeniedError` →
> `AuthzError`). **Boundary live gemacht:** Da die API-Fläche `fail()` (eigener JSON-Vertrag)
> statt `error()` nutzt, würde `handleAppError` (wirft `error()`) den Vertrag brechen — daher das
> vertrags-korrekte Pendant **`mapAppError`** (subsumiert `mapAccessDeniedError` + Taxonomie +
> **Infra-Eskalation zum Tracker**, gibt `{status,message}` für `fail()` zurück). Adoptiert in 3
> repräsentativen Routen (`documents.delete/update`, `collections.create`) — Domain/Validation→4xx
> statt 500, Infra→503+`fatal`. ~~`handleAppError` bleibt für `error()`-Kontexte (Page-Loads).~~
> **→ §9: `handleAppError` ist gelöscht** — es hatte 0 echte Aufrufer und duplizierte
> `mapAppError`; `error()`-Kontexte rufen `mapAppError` + `error(status, message)`. `mapAppError`
> ist die **eine** Boundary.
>
> **`mapAppError` flächendeckend ausgerollt (2026-06-19):** alle **43** Routen mit
> `mapAccessDeniedError`-Pattern nutzen jetzt `mapAppError` (Domain→400/Validation→422 statt 500,
> Infra→503+`fatal` statt Leck; AccessDenied identisch delegiert). `mapAccessDeniedError` bleibt
> der interne AccessDenied-Mapper. **Build-Pipeline verifiziert grün:** oxlint 0/0, prettier,
> svelte-check 0, alle Lint-Gates (migrations/env/openapi/soft-delete/layering), `vite build`.
> Dabei zwei **vorbestehende** Pipeline-Rotfärbungen behoben (v1/me-Link-Header-Test-Drift +
> 2 useless-spread-Warnungen) — auf HEAD via Stash als unabhängig bestätigt.
>
> **Weiterhin offen (Stand mittsessions — inzwischen überwiegend erledigt, → §9):**
> ~~restliche ~17 Fehlerklassen~~ (→ §9 erledigt: klassifiziert oder bewusst als Protokoll-Boundary
> ausgeschlossen, Registry in `errors.ts`), ~~Repo-Boundary-Gate~~ (→ §9 gebaut + blockierend),
> ~~M-5 Account-Dimension~~ (→ erledigt, `6596e44`), einzelne Route-**Reads** (offen, B-8),
> `documentRepository` (offen, B-2 — jetzt natürliche Fortsetzung). Aktueller Backlog: §8.

## 7. Restrisiken & offene Punkte

- **`includeDeleted`-Schlupfloch** (Phase 3): by-default-Filter, der per Flag umgangen wird,
  höhlt sich aus, wenn das Flag bequemer als korrekt ist → Lint-Flag + Begründungspflicht.
- **Gate-False-Positives** (§3): nur über versionierte Allow-Liste, nie über Pattern-Aufweichen.
- **Phase-0-Einzelfixes vs. Phase-3-Struktur:** die taktischen `isNull`-Ergänzungen werden in
  Phase 3 vom Repository abgelöst — die Tests aus §2.3 bleiben als Regressionsschutz erhalten.
- **`getBacklinks`/Predicate ohne `deletedAt` ist die letzte unfilternde Lese-Naht** — bis Phase 3
  das Repository koppelt, schützt allein das Soft-Delete-Gate (§3) vor neuen Wiederholungen.
- **Yjs-Cache wird bei Soft-Delete nicht abgeräumt (entdeckt bei P0-3):** `deleteDocument`
  (Soft-Delete) löscht **keine** `yjsDocuments`-Zeile. P0-3 entschärft das beim Lesen
  (`loadCollabInitialState` filtert `deletedAt` vor Cache **und** Fallback), aber die veraltete
  Cache-Zeile bleibt liegen. _Folgepunkt:_ `yjsDocuments` im **Permanent-Delete/Restore**-Pfad
  bzw. beim Repository-Umbau (Phase 3) mitziehen. Jetzt unkritisch, da der Lese-Guard greift.
- **Offene Live-Collab-Verbindungen werden bei Trash nicht zwangsgetrennt (entdeckt bei P0-3):**
  ein bereits verbundener Editor-Socket bleibt nach dem Trashen offen (separate
  A3-M-12-Connection-Registry-Frage). P0-3 verhindert nur **neues** Laden. _Folgepunkt:_ beim
  Trash optional `registerCollabConnection`-Sockets des Dokuments schließen.

---

## 8. Offener Backlog (Stand 2026-06-19)

Konsolidierte, bewusst vertagte Schuld nach Abschluss des Einstiegssprints. **Keine offenen
HIGH/MEDIUM-Findings mehr** — alle Audit-Findings sind geschlossen oder begründet herabgestuft.
Jeder Punkt mit Grund der Vertagung; Reihenfolge ≈ Wert/Aufwand.

| #   | Punkt                                                                                                                                                                                                                                                                                                                               | Schwere | Warum offen / Grund                                                                                                                                                                                                                                                                                                  | Aufwand |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| B-1 | **PoW/CAPTCHA-Eskalation** für identitätslose unauth. Endpunkte (`passkey:authenticate`, `oauth/token`, `oauth/register`) statt harter IP-Sperre (Rest von M-5)                                                                                                                                                                     | LOW–MED | Braucht **neue Infrastruktur** (PoW/CAPTCHA); eigenes Projekt. CGNAT-Hauptfälle (sso-discover/magic-link) sind bereits account-primär; OAuth-Init steht coarse.                                                                                                                                                      | L       |
| B-2 | **`documentRepository`** (Soft-Delete by-default, koppelt Access-Predicate + `deletedAt`)                                                                                                                                                                                                                                           | LOW     | Letzte ausstehende Repo-Domäne. Reader sind nach Phase 0 korrekt + Soft-Delete-Gate verhindert Drift; das Repo-Pattern existiert jetzt für 4 Tabellen (§9), `documents` wäre die natürliche Fortsetzung (Writes über `documentRepository`, dann ins Repo-Gate aufnehmen). Mehr Aufwand wegen Volumen der Doc-Writes. | M–L     |
| B-3 | ✅ **ERLEDIGT (§9, 2026-06-19):** Fehler-Taxonomie vervollständigt. Service-Errors (`ImageUploadError`→Validation, `MfaError`/`IdentityProviderError`→Domain) eingeordnet; OAuth/SCIM/SSRF/Unfurl/GitMirror/RowExpected **bewusst** ausgeschlossen (eigene Protokoll-/Spezial-Boundary) — als Registry in `errors.ts` dokumentiert. | LOW     | Commit `a140dc8`.                                                                                                                                                                                                                                                                                                    | —       |
| B-4 | **`mapAppError` in weitere Nicht-AccessDenied-Catches** + `parseBody`/`parseQuery`/`guard` konsequent                                                                                                                                                                                                                               | LOW     | Teil-erledigt (§9): `members`/`onboarding` nutzen jetzt `mapAppError`. Rest opportunistisch.                                                                                                                                                                                                                         | M       |
| B-5 | ✅ **ERLEDIGT (§9, 2026-06-19):** Repo-Boundary-Gate gebaut und **blockierend** in `yarn lint` (`scripts/check-repo-boundary.mjs`, config-getrieben). Bewacht Writes auf `{users, teams, notifications, apiKeys}`. Bewertung in §0.1 revidiert — siehe §9.                                                                          | LOW     | Commits `0b2182c`, `b02c12f`, `cc367c3`.                                                                                                                                                                                                                                                                             | —       |
| B-6 | **Migration-Runner-Härtung (§6a):** `ALTER TYPE … ADD VALUE` außerhalb TX/Savepoint                                                                                                                                                                                                                                                 | LOW     | **Präventiv** — Prod-Enum verifiziert gesund; betrifft nur den seltenen Savepoint-Fallback-Repair-Pfad (laut, nicht still). Deploy-kritischer Code → mit Sorgfalt.                                                                                                                                                   | S–M     |
| B-7 | **`api/v1/documents/*`-Handler entschlacken** (fette Handler → Use-Cases)                                                                                                                                                                                                                                                           | LOW     | Lesbarkeit/Wartbarkeit; keine Korrektheits-/Sicherheitslücke.                                                                                                                                                                                                                                                        | M       |
| B-8 | **Einzelne Route-Reads** im Handler (z. B. `deleteTeam`-Vorabread)                                                                                                                                                                                                                                                                  | LOW     | Das Layering-Gate erfasst nur **Writes**; diese Reads sind harmlos. Beim Anfassen in Services ziehen.                                                                                                                                                                                                                | S       |
| B-9 | **Collab/Trash-Folgepunkte (§7):** `yjsDocuments`-Cache bei Soft-Delete abräumen · offene Editor-Sockets bei Trash zwangstrennen                                                                                                                                                                                                    | LOW     | Lese-Guard (P0-3) greift bereits; rein hygienisch. Im Permanent-Delete/Restore-Pfad mitziehen.                                                                                                                                                                                                                       | S–M     |

**Empfohlene Reihenfolge, falls fortgesetzt:** B-1 (einziger mit echtem Sicherheitswert, aber
Infra-Projekt) → B-2 (`documentRepository`, jetzt natürliche Fortsetzung des etablierten
Repo-Patterns) → sonst rein opportunistisch beim nächsten Anfassen der jeweiligen Dateien. Nichts
davon ist akut; die Patterns sind durch Gates dauerhaft erzwungen.

---

## 9. Reviewer-Auflösung — Repository-Pattern + H-1-Vervollständigung (2026-06-19, Nachtrag)

Externes Entwickler-Feedback (dreimal eingefordert) verlangte vier konkrete Punkte. Sie sind
jetzt **vollständig abgearbeitet** (nicht als Schuld vertagt). Ehrliche Revision: §0.1 hatte ein
Voll-Repository als „anämische Boilerplate" abgelehnt und B-5 (Gate) als geringwertig eingestuft —
das war zu defensiv. Der Reviewer hatte recht: ohne Gate driftet das Pattern, und ein Repository,
das **semantische + generische** Methoden mischt (statt 20 anämischer Setter), ist genau der
richtige Schnitt.

### 9.1 Reviewer-Punkt → Auflösung

| Reviewer-Kritik                                                                                            | Auflösung                                                                                                                                                                                                                                                                                                                                    | Commits                                  |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| „An verschiedensten Stellen wird direkt in der DB insertet/geupdatet" → **Repository pro Tabelle/Domäne**  | **4 Repositories** als einzige Write-Punkte: `userRepository` (12 Dateien migriert), `teamRepository` (5), `notificationRepository` + `apiKeyRepository`. Methodik: semantische Methoden (`attachToTeam`, `detachAllFromTeam`, `markSystemAdmins`) **+** generische `update`/`updateWhere`/`insert`/`deleteWhere` — keine anämischen Setter. | `c7f4a0d`, `b02c12f`, `cc367c3`          |
| „Es fehlen Patterns, die Seiteneffekte bei Änderungen verhindern, gerade im DB-Kontext"                    | **Blockierendes Repo-Boundary-Gate** (`scripts/check-repo-boundary.mjs`, config-getrieben via `TABLE_REPOS`, in `yarn lint`). `db.(insert\|update\|delete)(<tabelle>)` ist außerhalb des Repos ein CI-Fehler. Schema-/Write-Änderung hat damit **genau einen Ort** und kann nicht durch die App rippeln. Scanner unit-getestet.              | `0b2182c`                                |
| „Gießkannen-try-catch verschluckt Magic-Link-Fehler generisch; DB-unreachable braucht andere Kritikalität" | **H-1-Sweep über alle ~190 infra-nahen catch-Blöcke** (Subagent-Audit): 2 HIGH + 13 MEDIUM gefixt — jeder verschluckte DB/Redis/Storage/Queue-Fehler eskaliert jetzt an den Error-Tracker (`fatal`/`error` + `subsystem`-Tag) statt als Normalfall durchzulaufen. Auth-Pfade (hooks, OAuth/SAML/OIDC-Callbacks) priorisiert.                 | `d8d63cd` (+ früher `sendMagicLink`-Fix) |
| „Klare Fehler-Trennung + schritt-abhängige Behandlung"                                                     | **Fehler-Taxonomie vervollständigt**: jede Custom-Error-Klasse ist klassifiziert oder als Protokoll-/Spezial-Boundary **bewusst** ausgeschlossen (Registry in `errors.ts`). Toter `handleAppError`-Duplikat entfernt → `mapAppError` ist die **eine** Request-Boundary (Routen `fail()`, load/page `error()`).                               | `a140dc8`, `0ab4c74`                     |

### 9.2 IP-Rate-Limiting / CGNAT (Reviewer-Punkt 4)

Bereits im Einstiegssprint (M-5) adressiert: die identitäts-tragenden Pfade (`sso-discover`,
`magic-link`) sind **account-primär** rate-limitiert, der IP-Bucket nur grober DoS-Schutz mit
höherem Threshold. Rest (identitätslose `oauth/token`/`register`/`passkey:authenticate`) → B-1
(PoW/CAPTCHA, eigenes Infra-Projekt).

### 9.3 Verifikation (Definition of Done)

- `yarn lint` grün: oxlint `--max-warnings 0`, prettier, **alle Gates** (repo-boundary,
  soft-delete, layering, migrations, env, openapi).
- `yarn check` (svelte-check): **0 errors**.
- Test-Suite: **1726/1727 grün** — der eine Ausreißer (`invitations.race` Concurrency-Test)
  ist ein last-induzierter 5s-Timeout im Voll-Suite-Lauf und besteht **isoliert** (kein
  Regress, vorbestehende Flakiness von Echt-Concurrency-Tests unter Parallel-Last).
- Jede Teilaufgabe einzeln committet (atomar), Pattern dauerhaft per CI-Gate erzwungen.
