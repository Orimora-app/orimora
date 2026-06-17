# API Design

> Gilt für `src/routes/api/**`. Übersetzt aus `.cursor/rules/api-design.mdc`. Allgemeine
> Server-Regeln (Load Functions, Auth-Guard, Events): `src/routes/CLAUDE.md`.

## Endpunkt-Konvention

- Pattern: `POST /api/<resource>.<action>` – z. B. `documents.list`,
  `documents.create`, `tags.search`.
- Kein REST-Purismus (kein GET für Queries mit Body).

## Request-Format (Input immer via Zod)

```typescript
const listSchema = z.object({
	collectionId: z.string().uuid().optional(),
	query: z.string().max(255).optional(),
	offset: z.number().int().min(0).default(0),
	limit: z.number().int().min(1).max(100).default(25),
});
```

## Response-Format

```typescript
{ data: T }                                           // Einzelobjekt
{ data: T[], pagination: { offset, limit, total } }   // Liste
{ error: string, message: string }                    // 4xx/5xx
```

## Paginierung

- Offset-basiert (`offset` + `limit`); Default `limit=25`, Max `100`; Response enthält `total`.

## Auth

- Browser: Cookie-Session (automatisch via hooks).
- API-Key: `Authorization: Bearer <token>`.
- Beides nutzt dieselben Endpunkte; Auth-Middleware entscheidet.

## Zwei API-Flächen (wichtig)

Es gibt **zwei** koexistierende APIs — nicht verwechseln:

1. **Interne App-API** — `POST /api/<resource>.<action>` (Action-basiert, oben), von der
   eigenen UI genutzt, Cookie-Session. Unversioniert; Breaking Change = neuer Action-Name,
   alter deprecated.
2. **Öffentliche/externe API** — `/api/v1/*` (stabiler Vertrag), von API-Keys (`Bearer kb_…`)
   und dem Obsidian-Plugin genutzt. **Hier gilt `/v1`** — das ist die Versionierungsfläche.
   (Die frühere Regel „kein `/v1`-Prefix" galt nur für die interne API und ist hier nicht
   anzuwenden.)

## Versionierung

- Interne API: unversioniert, Action-basiert. Öffentliche API: `/api/v1/*`; Breaking Change
  → `/api/v2/*`, `v1` bleibt bis Sunset.
- `/api/v1/*` hat eigene Sicherheits-Pflichten (Audit): **eigenes** Rate-Limit für schwere
  Endpunkte (L-2), API-Key-Caller bekommen einen **eigenen** Rate-Limit-Bucket statt den der
  UI-Session zu teilen (L-3), und **kein** `Access-Control-Allow-Origin: *` (L-7) — CORS nur
  auf erlaubte Origins.

## OpenAPI

- Schema-Definitionen neben Route-Dateien; OpenAPI-Spec aus Zod-Schemas generiert;
  Obsidian-Plugin nutzt generierten Client (orval).
