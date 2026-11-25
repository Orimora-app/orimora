# Service-Schicht — wo die Geschäftslogik lebt

> Gilt für `src/lib/server/services/**` (~60 Services, eine Datei pro Domäne: `documents.ts`,
> `collections.ts`, `api-keys.ts`, `shares.ts`, …). Quelle: `services/documents.ts`,
> `services/access-control.ts`.

## Verantwortung: Services vs. Route-Handler

- **Die ganze Geschäftslogik gehört in Services.** Route-Handler (`+server.ts`,
  `+page.server.ts`) machen nur: Input via Zod parsen → Actor aus `locals` bauen →
  Service aufrufen → Ergebnis als `json()` zurückgeben → `AccessDeniedError` auf Status mappen.
  Kein DB-Zugriff, keine Permission-Logik, keine Multi-Step-Workflows im Handler.
- Services sind **reine Funktionen**, kein Klassen-/Singleton-State. Eine Domäne = eine Datei.
- Services rufen Services auf (Komposition); Handler rufen Services, nie umgekehrt.

## Signatur-Vertrag (verbindlich)

```typescript
export async function createDocument(db: Db, input: CreateDocumentInput) { … }
export async function listDocuments(db: Db, teamId: string, …) { … }
```

- **`db` ist immer der erste Parameter** (Dependency Injection — keine globale DB-Instanz im
  Service). Der Typ ist `Db | DbOrTx`, damit der Service **innerhalb der Transaktion des
  Aufrufers** läuft: `db.transaction(tx => createDocument(tx, …))` reicht `tx` durch. So bleibt
  Atomicity über Service-Grenzen erhalten (siehe `db/CLAUDE.md`).
- **`teamId` wird explizit durchgereicht** und ist in **jeder** Query Teil der `WHERE`-Klausel
  (Mandantentrennung) — nichts liest team-übergreifend.
- Input über typisierte Interfaces (`CreateDocumentInput`), nicht lose Parameterlisten.

## Autorisierung im Service (nicht im Handler)

Mutierende Service-Funktionen prüfen Zugriff selbst über `assertResourceAccess` — sie
verlassen sich nicht darauf, dass der Handler schon geprüft hat:

```typescript
const { permission, isOwner } = await assertResourceAccess(
	db,
	actor,
	{ kind: 'document', id },
	'write',
	{ capability: 'document.create' }
);
```

- **`ServiceActor`** = `{ userId, teamId, isSystemAdmin, capabilities }` — aus `locals` gebaut,
  nicht der rohe `SessionUser`. Siehe `policies/CLAUDE.md` für das Capability/ACL-Modell.
- **`makeSystemActor(teamId)`** für System-initiierte Aktionen (Cron, Bootstrap) — **kein
  Singleton**, pro Iteration neu mit aktivem `teamId`. `isSystemAdmin: true` umgeht
  Capability- und Permission-Checks → sparsam und nur für Code ohne menschlichen Caller.
- **`AccessDeniedError`** trägt strukturierte Codes für deterministisches 4xx-Mapping:
  `NOT_FOUND` (Ressource nicht im Team — **keine Enumeration**, nicht 403), `NO_PERMISSION`,
  `NO_CAPABILITY`. Der Handler mappt diese Codes auf HTTP-Status; nicht „alles ist 403".
- Capability wird **vor** dem Resource-Lookup geprüft (Option `capability`); Listen filtern
  über die Access-Predicates, nie nachträglich im Code (IDOR — `policies/CLAUDE.md`).

## Weitere Pflichten

- **Writes über Repositories (M-4):** schreibende Zugriffe auf bewachte Tabellen (`users`,
  `teams`, `notifications`, `apiKeys`) laufen über das jeweilige Repository
  (`src/lib/server/repositories/`), nie roh `db.insert/update/delete(...)` im Service.
  Blockierendes Gate `lint:repo-boundary`. Details: `src/lib/server/repositories/CLAUDE.md`.
- **Atomicity:** Multi-Table-Writes in einer Transaktion, Upserts via `ON CONFLICT` — der
  Service nimmt `tx` entgegen, damit der Aufrufer mehrere Services atomar bündeln kann.
- **Events:** nach schreibenden Operationen Event in den Bus/Queue (siehe `routes/CLAUDE.md`,
  `queues/CLAUDE.md`) — innerhalb derselben Transaktion wo Konsistenz nötig ist.
- **Tests:** mutierende und compliance-kritische Services sind Pflicht-Test (Audit M-6),
  inkl. der ACL-Verweigerungspfade. Coverage `#lib/server/` ≥80 %.
- **Kein Loggen von PII/Secrets** aus Services (Root-Datenschutz, `observability/CLAUDE.md`).
