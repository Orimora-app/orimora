# SvelteKit Server-Konventionen

> Gilt für Server-Dateien unter `src/routes/**` (`+page.server.ts`, `+layout.server.ts`,
> `+server.ts`). Übersetzt aus `.cursor/rules/sveltekit-server.mdc`. API-spezifische Regeln:
> `src/routes/api/CLAUDE.md`.

## Load Functions (`+page.server.ts`)

- Immer typisiertes Return-Objekt.
- Fehler via `error()` aus `@sveltejs/kit`, nicht throw.
- DB-Zugriff über `locals.db` (injected in `hooks.server.ts`).
- Auth-Check über `locals.user` – Redirect wenn null.

```typescript
export const load: PageServerLoad = async ({ locals }) => {
	if (!locals.user) redirect(302, '/login');
	const docs = await getDocuments(locals.db, locals.user.teamId);
	return { documents: docs };
};
```

## API Routes (`+server.ts`)

- Immer `json()` Response mit explizitem Status.
- Input via Zod validieren (Schema im File oder `#lib/server/schemas/`).
- Fehler: `json({ error: 'message' }, { status: 4xx })`.
- Kein `try/catch` um den ganzen Handler – Fehler-Handling in hooks.
- **Klassifizierte Fehler → `mapAppError`** (`#lib/server/api-helpers.ts`): die **eine**
  Request-Layer-Boundary. Pattern: `const m = mapAppError(err, event); if (m) return fail(m.message, m.status); throw err;` (page/load: `error(m.status, m.message)`). Sie mappt
  `AppError` nach `kind` (domain→400, validation→422, authz→403, infra→503) **und eskaliert
  Infra-Fehler an den Error-Tracker** (`fatal` + `subsystem`, H-1). **Infra-Fehler (DB/Redis/
  Storage/Queue) nie still in einem catch verschlucken** — eskalieren oder als
  `InfrastructureError` rethrowen. Kein `handleAppError` mehr (entfernt).

```typescript
export const POST: RequestHandler = async ({ request, locals }) => {
	const body = schema.parse(await request.json());
	const result = await createDocument(locals.db, body);
	return json({ data: result }, { status: 201 });
};
```

## Auth-Guard

- Öffentliche Routes: `(auth)/`, `(shared)/`, `api/health`.
- Alles andere: `locals.user` muss existieren (`hooks.server.ts`).

## DB-Transaktionen

- Multi-Table-Writes über Drizzle Transactions; kein manuelles `BEGIN`/`COMMIT`.

## Events

- Nach jeder schreibenden Operation: Event in Queue pushen.
- Format: `{ type: 'documents.create', actorId, modelId, teamId, data }`.
