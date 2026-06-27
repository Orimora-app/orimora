# Design-Doc: Body-Schreibpfad konsolidieren — CRDT als einziger Body-Eigentümer

- **Datum:** 2026-06-27
- **Status:** Vorschlag zur Diskussion. Sensibler Eingriff ins Collaboration-Subsystem — vor Umsetzung reviewen.
  XL/sicherheitskritisch: erst dieses Design + Sign-off, dann Code.
- **Auslöser:** Eine via OriMCP `update_document` geschriebene Ergänzung wurde wiederholt zurückgerollt
  (Revision stieg selbstständig weiter, Änderung verschwand). Ursache verifiziert (siehe Root Cause).
- **Leitplanke:** Der Editor-Live-Pfad (tippender Nutzer) bleibt funktional unverändert erlebbar. Aber: der
  _Body-Schreibpfad_ dahinter wird konsolidiert — das ist der Kern dieses Docs (siehe §2b, §6).

> **Revisions-Hinweis (2026-06-27):** Diese Fassung ersetzt einen ersten Entwurf, der den Fix auf einen
> in-process `openDirectConnection`-Aufruf reduzierte und die volle Sanierung als YAGNI vertagte. Zwei
> verifizierte Befunde haben das gekippt: (1) der MCP-Server läuft in **zwei** Transporten, einer davon ein
> **eigener Prozess** (stdio) — ein in-process-Hack bricht dort und reintroduziert genau den Datenverlust;
> (2) der Editor-Body-Pfad ist **heute schon** ein ungekoppelter Dual-Writer mit Revisions-Lücken. Der „kleine
> Fix" hätte die Fehlstruktur an einer Kernstelle zementiert. Diese Fassung baut die Zielstruktur, gestuft.

---

## 1. Problem

Body-Schreibzugriffe, die **nicht** über den Yjs/WebSocket-Editor laufen (MCP, REST-API v1, Obsidian-Plugin),
schreiben nur `documents.content`. Bei einem Dokument mit collaborative-State werden sie

- **nicht angezeigt** (der Editor lädt bevorzugt den Yjs-State, nicht `documents.content`) und
- **überschrieben** (der Store-Hook spiegelt den alten Yjs-State zurück nach `documents.content`).

Ergebnis: stiller Datenverlust für externe Writes auf bereits kollaborativ bearbeitete Dokumente.

Zweiter, bislang unbenannter Teil desselben Defekts: Auch der **Editor selbst** schreibt `documents.content`
über zwei ungekoppelte Pfade (HTTP-Save + Yjs-Mirror) mit unterschiedlichen Debounces. Reine Yjs-Edits ohne
parallelen HTTP-Save erzeugen **stille Revisions-Lücken** (der Mirror bumpt `revision` bewusst nicht → kein
Snapshot). Der Bug ist also nicht „MCP gegen Editor", sondern **fehlende Eigentümerschaft des Bodys** generell.

## 2. Root Cause (verifiziert)

Zwei Repräsentationen desselben Bodys, beim externen Write nicht synchron:

- `documents.content` (TipTap-JSON) — kanonisch für Export/Suche/GC/Backlinks.
- `yjsDocuments.state` (binärer CRDT, `db/schema/collaboration.ts:14-20`) — **autoritativ für den Editor**.

Belege:

1. **Laden bevorzugt den CRDT-State:** `loadCollabInitialState` gibt `yjsDocuments.state` zurück, sobald er
   existiert; `documents.content` ist nur Fallback, wenn kein State da ist (`collaboration/hocuspocus.ts:155-163`
   vs. `165-191`). Nach dem ersten kollaborativen Edit existiert der State immer.
2. **Store-Hook spiegelt zurück:** `mirrorYStateToDocumentContent` schreibt bei jedem Persist den Y.Doc-Inhalt
   nach `documents.content` — ohne `revision`-Bump (`hocuspocus.ts:232-244`, aufgerufen im `store`-Hook `488-492`).
3. **Externer Write fasst den State nie an:** `saveDocumentContent` schreibt nur `content/text/revision/snapshot/
backlinks` per `db.update(documents)` (`services/documents.ts:702-803`). Kein `yjsDocuments`-Update. Es gibt
   nur die Richtung Yjs→content, **keine** Gegenrichtung.
4. **Der Editor schreibt content doppelt:** Client-Save sendet `{id, content, text}` an `/api/documents.update`
   (`documentSave.svelte.ts:106-124`, `CONTENT_DEBOUNCE_MS = 1000`), **parallel und unkoordiniert** zum Yjs/WS-
   Sync. `saveDocumentContent` bumpt `revision`, throttled einen Snapshot (`REVISION_THROTTLE_MS`, speichert den
   **alten** Stand) und reindexiert Backlinks; der Yjs-Mirror schreibt nur `content/text`. Race-Folge: ein Mirror-
   Write kann content erneuern, ohne dass `revision`/Snapshot nachziehen.

Warum „Editor war zu" trotzdem überschrieben wurde: Der Mirror bumpt `revision` bewusst nicht; die beobachteten
Revisions-Sprünge stammen aus `saveDocumentContent` — es lief also noch eine Session (anderes Gerät/Tab oder
Hocuspocus-Puffer). Der Sichtbarkeits-Teil bestünde aber auch ganz ohne Session.

## 2b. Architektur-Einordnung (SoC / CQRS) — und warum die Sanierung _nicht_ YAGNI ist

Der Bug ist ein Symptom fehlender Schichtung:

- **Zwei Sources of Truth.** Body in `yjsDocuments.state` _und_ `documents.content`, einseitig per Mirror
  gekoppelt; keine eindeutige Eigentümerschaft.
- **`documents.content` mit Doppelrolle.** Gleichzeitig abgeleitete Read-Projektion _und_ direkte Write-Senke
  externer Clients **und** des Editor-HTTP-Saves.
- **Body und Metadaten vermischt.** `saveDocumentContent` schreibt Body (`content/text`) und Metadaten
  (`revision`/Snapshot/Backlinks) in einem — zwei Domänen, unterschiedliche Eigentümer, unterschiedliche
  Frische-Anforderungen.
- **Leaky Abstraction / fehlender Port.** Keine `DocumentBody`-Abstraktion; jeder Writer kennt entweder rohes
  SQL oder (im neuen Entwurf) die in-memory-CRDT-Infra.
- **Inkonsistenter Zustand darstellbar.** `content ≠ state` und `content-neu / revision-alt` sind real erreichbar.

Im Kern ein **unvollständiges CQRS** (Write-Model = CRDT, Read-Model = `documents.content`), bei dem das
Read-Model fälschlich auch beschrieben wird.

**Korrektur gegenüber Entwurf 1:** Der erste Entwurf nannte diese Analyse korrekt, vertagte die Sanierung
dann aber als YAGNI/Rule-of-Three und schlug einen reinen in-process `openDirectConnection`-Aufruf vor. Das
ist an dieser Stelle die **falsche** Entscheidung, aus zwei harten Gründen:

1. **Der in-process-Hack ist nicht korrekt über Prozessgrenzen** (§4, C2): der stdio-MCP-Server ist ein
   eigener Prozess und würde einen zweiten Hocuspocus gegen dieselbe Tabelle booten.
2. **Er zementiert den Dual-Writer**, statt ihn aufzulösen — er macht _jeden_ Writer zusätzlich von der
   in-memory-Singleton-Lokalität und der y-prosemirror-Internal-API abhängig. Das ist weniger skalierbar,
   nicht mehr.

**Zielform (SoC-konform):**

- **CRDT (`yjsDocuments.state`) ist der einzige Body-Eigentümer.** Jeder Body-Write — Editor, MCP, REST,
  Obsidian — wird zu einer Yjs-Mutation am autoritativen Doc.
- **`documents.content`/`text` ist reine Projektion**, geschrieben **ausschließlich** von _einer_
  Projektionsfunktion (`projectBodyToContent`), nie direkt von einem Writer.
- **Ein Body-Command-Port** ist der einzige Weg, einen Body zu ändern. Nur seine Implementierung kennt Yjs.
- **Metadaten (`revision`/Snapshot/Backlinks) sind Event-Consumer** eines `body-changed`-Events, abgeleitet aus
  dem **real persistierten** Y-State — nicht synchroner Co-Write.

## 3. Scope — drei Core-Flächen, zwei MCP-Transporte

`saveDocumentContent` ist **kein** MCP-exklusiver Pfad. Aufrufer (verifiziert):

| Aufrufer                             | Stelle                                                                                               | Prozess                     | Kategorie                         |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- | --------------------------- | --------------------------------- |
| MCP `update_document`                | `mcp/server.ts:1179`                                                                                 | **siehe Transport-Tabelle** | extern (betroffen)                |
| MCP `append`/`insert_after_heading`  | `mcp/server.ts:1312` (`saveMarkdownBody`)                                                            | s. u.                       | extern (betroffen)                |
| MCP `quick_capture`/`journal_append` | `mcp/brain-tools.ts:106-114`                                                                         | s. u.                       | extern (betroffen)                |
| REST `documents.update`              | `routes/api/documents.update/+server.ts:59`                                                          | App-Prozess                 | **Editor-only (verifiziert)**     |
| REST `v1/documents/[id]`             | `routes/api/v1/documents/[id]/+server.ts:121,140`                                                    | App-Prozess                 | extern (Obsidian etc., betroffen) |
| **Editor-Browser**                   | `lib/stores/documentSave.svelte.ts:84,91,108` + `doc/[id]/+page.svelte:340,368` → `documents.update` | App-Prozess                 | **Live-Pfad**                     |

> **`documents.update` ist beweisbar Editor-only** (projektweiter Grep: nur Editor-UI + ein e2e-Test; kein
> Treffer in Obsidian-Plugin/n8n-Node/Importern). Strukturell abgesichert: `hooks.server.ts:327-346` setzt
> `locals.user` für `Bearer kb_…` nur auf `isApiKeyRoute` (`/api/v1/*`, `attachments.upload`,
> `uploads/attachments/`) — `documents.update` ist nicht dabei → API-Key-Calls erhalten kein `user`,
> `requireCapabilityUser` wirft 401. Externe Clients erreichen den Endpoint also gar nicht; sie nutzen
> `PATCH /api/v1/documents/{id}`. **Folge:** Nach Stufe 3 (Editor-Body → Yjs-only) bleibt **keine** Restlücke
> auf `documents.update` — es gibt keinen Nicht-Editor-Aufrufer zu migrieren.

**MCP läuft in zwei Transporten über _dieselbe_ `createMcpServer`-Tool-Implementierung:**

| Transport       | Einstieg                                  | Prozess                                          | Teilt Hocuspocus-Singleton?                   |
| --------------- | ----------------------------------------- | ------------------------------------------------ | --------------------------------------------- |
| HTTP `/api/mcp` | `routes/api/mcp/+server.ts:144`           | **App-Prozess** (mit Hocuspocus)                 | **Ja** (`Symbol.for('orimora.collabServer')`) |
| **stdio**       | `src/mcp-server/index.ts:35` (`yarn mcp`) | **eigener Node-Prozess** (Claude Desktop/Cursor) | **Nein — eigenes globalThis**                 |

→ Verifiziert: `src/mcp-server/index.ts:19,35` ruft dasselbe `createMcpServer(db, auth)` wie die HTTP-Route.
Ein Tool, das über `getCollaborationServer().openDirectConnection()` schreibt, träfe im stdio-Prozess einen
**frischen, zweiten** Hocuspocus → Multi-Instanz-ohne-Redis-Bruch (§4 C2) → erneuter stiller Datenverlust.
**Konsequenz:** Body-Writes dürfen nie prozesslokal an „irgendeinen" Hocuspocus gehen, sondern immer an die
_eine_ Autorität. Genau das leistet der Body-Command-Port mit seinen zwei Transport-Implementierungen (§6).

**Kritische Editor-Konsequenz:** Der Editor nutzt `documents.update`→`saveDocumentContent` (debounced) für
`revision`/Snapshot/Backlinks, **parallel** zum Yjs/WS-Live-Write. Würde man `saveDocumentContent` generell
über den Yjs-Layer leiten, setzte der debounced Save (mit minimal veraltetem Content) die neueren Live-Edits
zurück. Die Lösung ist nicht „Editor anfassen vs. nicht anfassen", sondern: **Body raus aus dem HTTP-Save**
(der Editor treibt den Body nur noch über Yjs), **Metadaten als Server-seitige Ableitung** des persistierten
Y-States (§6, Stufe 3). Das ist der Punkt, der den heutigen Race (Mirror ohne revision-Bump) zugleich behebt.

## 4. Constraints & Annahmen (kritisch)

- **C1 — Editor-UX unverändert.** Der tippende Nutzer erlebt keinen Bruch. _Aber:_ der Body-Schreibpfad hinter
  dem Editor wird in Stufe 3 umgebaut (Body→Yjs-only, Metadaten→Event). Das ist bewusst und gated.
- **C2 — Single-Body-Authority statt Single-Prozess.** Die eigentliche Invariante ist nicht „ein Prozess",
  sondern **pro Dokument genau eine schreibende Y.Doc-Autorität**. Befund: ein App-Prozess (kein cluster/PM2/
  Replica; Hocuspocus als in-process-Singleton, WS-Upgrade via `hooks.server.ts:189`/`server.js`), Coolify-
  Default = 1 Replica. **Aber** der stdio-MCP-Prozess (§3) ist _bereits heute_ eine zweite Instanz, sobald ein
  Tool den Collab-Server berührt — die Multi-Instanz-Realität existiert also schon, nicht erst „bei Replicas".
  Der Port (§6) hält die Invariante prozessübergreifend ein.
    - **Redis-Realität (geklärt):** Redis läuft, aber als ephemerer KV-Store (Rate-Limiting, WebAuthn-Challenges,
      SAML-Cache, Notification-Dedup, Health). Der geteilte Client (`server/redis.ts`) ist **bewusst ohne Pub/Sub**
      (single `ioredis`). `@hocuspocus/extension-redis` braucht Pub/Sub mit eigenen Verbindungen → „Redis ist da"
      ≠ Collab-Skalierung gelöst. Nachrüstbar als separate Pub/Sub-Connections, nicht über den Shared-Client.
- **C3 — `updateYFragment` ist interne y-prosemirror-API.** Öffentlich exportiert (`sync-plugin.d.ts:92`),
  Binding-intern; die `meta`-Signatur `{mapping, isOMark}` ist versionsabhängig (in manchen Versionen ist
  `isOMark` eine Funktion, kein `Map`). → y-prosemirror-Version pinnen, Round-trip-Test als Gate.
- **C4 — Persistenz ist async/debounced.** `store` mit `debounce: 2000`/`maxDebounce: 10000`
  (`hocuspocus.ts:262-263`). Nach einem server-seitigen `transact` ist der State im in-memory-Doc, aber noch
  nicht zwingend in der DB. → **Read-after-Write darf nicht von der DB-Persistenz abhängen** (siehe C6/§5).
- **C5 — Round-trip-Treue.** `markdownToTiptapJson`/JSON → `updateYFragment` → (`store`) → `yDocToProsemirrorJSON`
  muss verlustfrei sein. RMW-Operationen (`append`/`insert`) bleiben durchgängig in ProseMirror-JSON; nur der
  _neue_ Chunk wird aus Markdown konvertiert, der Bestand **nie** durch Markdown gedreht.
- **C6 — Read-your-Writes ist Pflicht (neu, verifiziert).** 6 Konsumenten lesen den Body synchron unmittelbar
  nach einem Write (§5). Der Port garantiert Frische via **synchronem Write-Through** der Projektion — die
  CRDT-Binärpersistenz darf async sein, die Content-Projektion in der DB ist nach dem Command-Return **fresh**.
- **C7 — Keine Optimistic Concurrency auf `revision` (verifiziert).** Kein `If-Match`/ETag; der Client trackt
  `revision` nicht (HTTP-Response gibt nur `{id}`). → `revision` async/aus Event zu bumpen ist client-seitig
  unkritisch. (Der einzige reale Konsument ist die Snapshot-/Verlaufslogik selbst.)

## 5. Blast Radius — wer liest den Body und braucht Frische (verifiziert)

Damit „content wird Projektion" keine 20 Features bricht, ist die entscheidende Frage: wer liest
`documents.content`/`text` und braucht Read-after-Write?

**🔴 Synchrone Frische erforderlich (Read-after-Write im selben Flow) — durch C6 Write-Through abgedeckt:**

| Reader                               | Stelle                                     | Warum frisch                                                 |
| ------------------------------------ | ------------------------------------------ | ------------------------------------------------------------ |
| REST v1 PATCH → Rückgabe             | `v1/documents/[id]/+server.ts:201`         | gibt `fresh = findDocument()` zurück                         |
| `documents.export` (MD/JSON/ZIP)     | `documents.export/+server.ts:24,44,68,104` | Save → sofort Export                                         |
| MCP `get_document`                   | `mcp/server.ts:337,359`                    | Agent schreibt → liest zurück                                |
| MCP `copy_document`                  | `mcp/server.ts:1003,1018`                  | stale = falsche Kopie                                        |
| MCP `quick_capture`/`journal_append` | `brain-tools.ts:86,102`                    | liest Bestand zum Anhängen (stale = falsche Append-Position) |
| `saveDocumentContent` Equality-Gate  | `documents.ts:717,738`                     | liest aktuellen content für `contentChanged`                 |

**🟢 Eventual Consistency tolerierbar (Sekunden-Lag ok):** FTS-Suche über `documents.text`
(`search.ts:87-117`), Attachment-GC (`attachment-gc.ts:80,86`, Cron + 48 h Grace), folder-git-mirror
(`folder-git-mirror.ts:251,268`, BullMQ), GDPR-Export (`user-export.ts:106`), Public-Shares
(`shares.ts:152`), Access-Control-Attachment-Check (`access-control.ts:509`), Revisions-Diffs/Restore
(immutable Snapshots, `documents.ts:2043,2130`).

**Folgerung:** Die kritischen 6 sind genau die, die der **Write-Through der Projektion** synchron bedient.
Alle übrigen sind ohnehin lag-tolerant. Damit ist die Umstellung regressionssicher _gdw._ der Port nach
`transact` synchron `projectBodyToContent` ausführt (Content/Text in `documents` sofort frisch) und die
CRDT-Binärpersistenz dem async `store` überlässt.

## 6. Empfohlener Plan — gestuft, jede Stufe steht für sich

### Stufe 0 — Guard gegen stillen Verlust, transport-aware (sofort, risikoarm)

- Helper `hasCollabState(db, id): Promise<boolean>` (Existenz einer `yjsDocuments`-Zeile).
- **Out-of-Process-Writer (stdio-MCP)** auf Collab-Docs: mit maschinenlesbarem Fehler
  `DOCUMENT_IS_COLLABORATIVE` ablehnen, statt still zu überschreiben.
- **In-Process-Writer** (HTTP-MCP, REST v1): dürfen vorerst weiter (kein zweiter Hocuspocus), werden in
  Stufe 1 auf den Port gehoben.
- Editor-Pfad (`documents.update` aus der UI) ausgenommen.
- **Trade-off offenlegen:** Praktisch jedes je geöffnete Dokument hat eine `yjsDocuments`-Zeile → der Guard
  lehnt stdio-`quick_capture`/`journal_append` auf aktiv genutzte Docs hart ab. Das ist gewollt (Hard-Fail
  statt stillem Verlust), aber spürbar — daher ist Stufe 1 zeitnah zu liefern, nicht „irgendwann".
- Voll reversibel (reiner Pre-Check, kein Datenpfad geändert).

### Stufe 1 — Body-Command-Port + Content-Write-Through (der eigentliche Fix)

**Der Port — der einzige Weg, einen Body zu ändern:**

```ts
export interface DocumentBodyService {
	/** Ersetzt den gesamten Body. Gibt den projizierten, FRISCHEN Stand zurück (Read-your-Writes). */
	replaceBody(documentId: string, content: TiptapJson, actor: Actor): Promise<BodyChangeResult>;
	/** Read-modify-write am autoritativen Doc, atomar in EINEM transact. */
	appendBody(documentId: string, chunk: TiptapJson, actor: Actor): Promise<BodyChangeResult>;
	insertAfterHeading(
		documentId: string,
		heading: string,
		chunk: TiptapJson,
		actor: Actor
	): Promise<BodyChangeResult>;
}
export interface BodyChangeResult {
	content: TiptapJson;
	text: string;
} // synchron verfügbar, vor DB-Persist
```

**In-Process-Implementierung** (lebt, wo Hocuspocus lebt — App-Prozess):

```ts
// Pseudocode — kein History-Kommentar, finale Form
async function applyBody(documentId, mutate /* (pmDoc) => pmNode */, actor) {
	const conn = await getCollaborationServer().openDirectConnection(documentId);
	let projected: BodyChangeResult;
	try {
		await conn.transact((doc) => {
			const fragment = doc.getXmlFragment('prosemirror');
			const current = yXmlFragmentToProsemirrorJSON(fragment); // Bestand als JSON, NICHT via Markdown
			const next = mutate(current); // replace | append | insertAfterHeading
			const pmNode = getEditorSchema().nodeFromJSON(next); // validiert; wirft vor jedem Write
			updateYFragment(doc, fragment, pmNode, { mapping: new Map(), isOMark: new Map() }); // C3
			projected = projectBodyToContent.derive(pmNode); // gleiche Funktion wie der store-Hook
		});
		// Write-Through: documents.content/text SOFORT frisch (C6) — eine Quelle, projectBodyToContent
		await projectBodyToContent.persist(documentId, projected);
	} finally {
		await conn.disconnect();
	}
	return projected;
}
```

**Out-of-Process-Implementierung** (stdio-MCP): öffnet **niemals** einen eigenen Hocuspocus, sondern schickt
das Command an die _eine_ Autorität. Zwei Varianten:

- **Command-Inbox (empfohlen, Outbox-Pattern #21):** transaktionaler Insert in `document_body_commands`; die
  Collab-Autorität drained und applied exactly-once → Durability, Replay, echte Atomarität, keine HTTP-Kopplung.
- **Internal-RPC (leichter, für jetzt):** authentifizierter interner Endpoint im App-Prozess, der die
  In-Process-Impl ausführt. Schneller zu bauen, aber ohne Replay/Durability.

**Umstellung:** MCP-Tools (`mcp/server.ts:1179,1312`, `brain-tools.ts`) und REST v1 rufen **nur** den Port,
nie `saveDocumentContent`, nie rohes SQL auf den Body. RMW-Tools (`append`/`insert_after_heading`,
`quick_capture`/`journal_append`) lesen den Bestand **aus dem Port** (= autoritativer Y.Doc), nicht aus der
ggf. stale DB. `create_document` bleibt unverändert (neue Docs ohne State; Lazy-Convert greift).

**Was Stufe 1 schon herstellt:** externe Writes sind konsistent + sofort sichtbar + read-your-writes-frisch,
ohne den Editor anzufassen. `documents.content` hat nur noch zwei Schreiber (Editor-HTTP-Save + Projektion) —
einer weniger als heute; in Stufe 3 fällt der Editor-HTTP-Body-Write weg → genau ein Schreiber.

### Stufe 2 — `documents.content` zur reinen Projektion machen

- `content`/`text` aus `saveDocumentContent` entfernen; `projectBodyToContent` ist der **einzige** Content-
  Writer (eager per Port-Write-Through _und_ lazy im `store`-Hook — **eine** Funktion, zwei Aufrufstellen,
  ein Eigentümer).
- Damit ist „inkonsistenter Zustand darstellbar" strukturell ausgeschlossen.

### Stufe 3 — Editor-Body über Yjs-only, Metadaten als `body-changed`-Consumer

- Der Editor sendet **keinen** Body (`content`/`text`) mehr an `documents.update`; der Body fließt nur über
  Yjs/WS. Non-Body-Metadaten (Title, Emoji, Layout/`fullWidth`) bleiben auf dem `documents`-Table-Write.
- `revision`-Bump, Snapshot (throttled) und `updateDocumentLinks` werden **Consumer eines `body-changed`-
  Events**, das nach dem persistierten `store` aus dem **realen** Y-State abgeleitet wird.
- **Behebt zugleich** den heutigen Race (Mirror ohne revision-Bump → stille Lücken) und meine Snapshot-≠-
  Merge-Divergenz: Snapshot und Backlinks stammen dann immer aus dem tatsächlich gemergten, persistierten Body.
- Sensibelster Schritt (Editor-Kernpfad) → eigener Workstream, schwere Regressionstests (§8), Sign-off.

### Stufe 4 — Skalierung (erst bei Bedarf, reine Infra)

Weil der Port Writer ortsunabhängig macht, ist Skalierung kein App-Rewrite: entweder **Document-Sharding**
(Router leitet alle Connections + Body-Commands für Doc D an die eine besitzende Instanz) oder
**`@hocuspocus/extension-redis`** (Pub/Sub über eigene Verbindungen). Harte Invariante bleibt: pro Dokument
eine schreibende Autorität.

## 7. Bewusst akzeptierte Restrisiken

- **Keine harte Atomarität** zwischen CRDT-Binärpersistenz (async) und der Content-Projektion. Durch den
  Write-Through ist `documents.content` zwar sofort frisch, aber `yjsDocuments.state` folgt erst mit `store`.
  Crash dazwischen → Content frisch, Binär-State alt; beim nächsten Load gewinnt der ältere Binär-State und
  überschreibt die Projektion. Mit der **Command-Inbox** (Stufe 1, Variante A) ist das exactly-once reparierbar.
- **`updateYFragment`-Kopplung** (C3) — Version pinnen, Round-trip-Test als Gate.
- **Stufe-0-Guard** lehnt stdio-Writes auf Collab-Docs hart ab, bis Stufe 1 steht (bewusster Trade-off).

## 8. Testplan

- **Read-your-Writes (C6, das Kernrisiko):** für **jeden** der 6 kritischen Reader (§5) ein Test:
  Port-Write → unmittelbarer Read liefert den neuen Stand (REST v1 PATCH-Rückgabe, Export, MCP
  `get_document`/`copy_document`/`quick_capture`/`journal_append`, Equality-Gate).
- **Unit:** nach Port-Write sind `documents.content` (sofort, Write-Through) und `yjsDocuments.state` (nach
  `store`) konsistent; Round-trip via `yDocToProsemirrorJSON` verlustfrei (C5).
- **Integration ohne Session:** MCP `update_document` → `loadCollabInitialState` liefert den neuen Inhalt;
  kein Rollback nach Debounce.
- **Integration mit aktiver Session:** zweiter Client sieht das MCP-Update live; gleichzeitiges Tippen wird
  gemergt, nicht zurückgesetzt.
- **stdio-Transport:** Out-of-Process-Write geht über Inbox/RPC, **kein** zweiter Hocuspocus; Ergebnis landet
  in der einen Autorität (Regressionstest gegen den §3-Blocker).
- **append/insert:** RMW bleibt in JSON; Bestand wird nie durch Markdown gedreht (Custom-Nodes überleben).
- **Stufe 3 — Editor-Regression:** schnelles Tippen, reine Yjs-Edits ohne HTTP-Save → `revision`/Snapshot
  ziehen über das `body-changed`-Event nach (beweist, dass die heutigen Lücken weg sind); paralleler
  Metadaten-Save (Title/Emoji) setzt nichts am Body zurück.
- **Guard (Stufe 0):** stdio-Write auf Collab-Doc → `DOCUMENT_IS_COLLABORATIVE`, kein DB-Write.

## 9. Rollback

- Stufe 0: Guard hinter Flag/entfernbar (reiner Pre-Check).
- Stufe 1: Port-Aufrufer auf `saveDocumentContent` zurückdrehen (alter Bug kehrt zurück, kein neuer Schaden);
  Port-Code ist additiv.
- Stufe 2/3: berühren den Editor-Kernpfad — nur mit grünem Regressions-Gate mergen; Rollback = Body-Write
  in `saveDocumentContent` + HTTP-Save reaktivieren.

## 10. Offene Fragen (vor Umsetzung klären)

1. ~~**Deployment-Topologie / Single-Prozess**~~ — präzisiert: nicht „ein Prozess", sondern **eine Body-
   Authority pro Doc** (C2). Der stdio-Prozess ist die reale zweite Instanz → Port mit Out-of-Process-Transport.
2. **Out-of-Process-Transport:** Command-Inbox (durable, exactly-once, mehr Bau) **oder** Internal-RPC
   (schneller, kein Replay)? Empfehlung: RPC für Stufe 1, Inbox als Härtung sobald Atomarität zählt.
3. ~~**`documents.update` extern**~~ — **geklärt:** beweisbar Editor-only (projektweiter Grep + Auth-Gate in
   `hooks.server.ts:327-346`, das `Bearer kb_…` nur auf `/api/v1/*` zulässt). Keine Restlücke nach Stufe 3.
4. **Stufe-3-Schnitt:** Reicht es, `revision`/Snapshot/Backlinks an `body-changed` zu hängen, oder braucht der
   Client künftig die `revision` in der Response (heute nicht, C7)?
5. **Scope-Reihenfolge:** Stufe 0+1 (MCP, beide Transporte) zuerst; REST v1/Obsidian in Stufe 1 mit aufnehmen
   oder unmittelbar danach (eigene Tests/Changelog für externe API-Konsumenten)?

---

## 11. Beschlossene Entscheidungen (2026-06-27)

Optimierungsziel: bestmögliche Architektur, Sicherheit, Skalierbarkeit (nicht Tempo).

- **E1 — Transport: Internal-RPC + synchroner Dual-Flush; Command-Inbox bewusst später.**
  Der Out-of-Process-Writer (stdio-MCP) schickt sein Body-Command per authentifiziertem internen RPC an die
  _eine_ Body-Authority (App-Prozess), die es über den In-Process-Port ausführt und den **frischen**
  projizierten Stand zurückgibt. Server-seitige Commands flushen `documents.content` **und** `yjsDocuments.state`
  **synchron** (nicht erst über den debounced `store`).
  _Begründung:_ Die Inbox ist async → bricht Read-your-Writes (C6) für die im **selben** stdio-Prozess
  laufenden Reader (`get_document`/`copy_document`/`quick_capture`/`journal_append`). RPC liefert
  Read-your-Writes prozessübergreifend geschenkt (App-Write-Through committet **vor** der RPC-Antwort →
  Postgres-Sichtbarkeit). Der Dual-Flush schließt das §7-Crash-Fenster ohne Inbox. RPC ist zudem das
  Sharding-Primitiv für Stufe 4 („route Command an D's Owner"). Inbox bleibt optionale Apply-Härtung, falls
  garantierte Zustellung bei App-Down je nötig wird — orthogonal zum Transport.
- **E2 — Scope: alle externen Writer in Stufe 1.** MCP (beide Transporte) **und** REST v1/Obsidian gehen
  gemeinsam auf den Port. Ein halb-migrierter Zustand (MCP über Port, REST v1 über `saveDocumentContent`) wäre
  derselbe Dual-Writer, nur kleiner. REST v1 ist in-process → der Umbau ist trivial (Port statt
  `saveDocumentContent`). Getrennte Commits/Changelog ja, getrennte Stufen nein.
- **E3 — Tiefe: volles 0–3 als Definition-of-Done, ausgeliefert in gateten PRs; nicht bei 1 stoppen, kein
  Big-Bang.** Nach Stufe 1 hat `documents.content` noch zwei Schreiber und die Editor-Revisions-Race besteht
  fort — „Bug gefixt, Struktur unrein". Stufe 2+3 fassen den Kernpfad an → eigene gatete PRs mit
  Regressions-Gate + Sign-off (XL-Regel), nicht in einem Riesen-PR. Stufe 4 (Sharding/Redis) erst bei realer
  zweiter Replica; durch den Port reine Infra-Änderung.
- **E4 — Stufe-0-Guard greift für _alle_ externen Writer (Verschärfung).** Nicht nur stdio: in Stufe 0 schreiben
  auch HTTP-MCP/REST v1 noch über `saveDocumentContent` und verlören auf Collab-Docs still. Daher lehnt der
  Guard **jeden** externen (Nicht-Editor-)Body-Write auf ein Collab-Doc ab. Transport-Unterscheidung gehört
  erst in Stufe 1 (RPC vs. direkter Port). Stiller Verlust ist schlimmer als ein klarer Fehler; das Fenster bis
  PR B ist kurz.
- **E5 — Sicherheits-Konsolidierung als Pflichtteil des Ports.** Der Port erzwingt die projektweit geforderte
  Zwei-Ebenen-Autorisierung (Capability **und** Resource-Permission auf _diesem_ Dokument) + Published/Read-only
  an **einer** Stelle, re-validiert auf der Body-Authority (Defense-in-Depth, dem schreibenden Prozess wird nicht
  vertraut). Konsolidiert die heute über `saveDocumentContent`/MCP-Tools/REST v1 verstreuten Checks → kleinere
  IDOR-Fläche. PRs mit Auth-Bezug bekommen `security:`-Label + zweiten Review-Durchlauf.

## 12. Implementierungsplan — PR A + PR B

Gemeinsame Gate-Compliance (alle PRs): `yarn lint` (repo-boundary/layering/soft-delete/file-size — neue Dateien
< 500 Zeilen), keine DB-Writes in `routes/**` (Endpoints rufen Services), Tests Pflicht, kein `any`, kein
`console.*`. `documents`/`yjsDocuments` sind **nicht** in der bewachten Repo-Boundary-Liste
(`users`/`teams`/`notifications`/`apiKeys`) → kein Repository-Zwang, aber Write-Punkt bleibt zentral im Service.

### PR A — Stufe 0: transport-aware Guard (`fix(collab): guard external body writes on collaborative docs`)

**Ziel:** stillen Verlust sofort stoppen, voll reversibel, kein Datenpfad geändert.

- **Neu** `src/lib/server/collaboration/collab-state.ts`:
    - `hasCollabState(db: DbOrTx, documentId: string): Promise<boolean>` — Existenz einer `yjsDocuments`-Zeile.
    - `assertNotCollaborative(db, documentId): Promise<void>` — wirft `AppError('DOCUMENT_IS_COLLABORATIVE')`
      (domain → 422 via `mapAppError`), maschinenlesbar.
- **Aufrufstellen (externe Body-Writes, vor dem Write):**
    - `mcp/server.ts:1179` (`update_document`), `mcp/server.ts:1312` (`saveMarkdownBody` → `append`/
      `insert_after_heading`), `mcp/brain-tools.ts:106` (`quick_capture`/`journal_append`).
    - `routes/api/v1/documents/[id]/+server.ts:121,140` (REST v1).
    - **`create_document` ausgenommen** (kein State). **`documents.update` ausgenommen** (Editor-only, §3 verifiziert).
- **Tests:**
    - externer Write auf Collab-Doc → `DOCUMENT_IS_COLLABORATIVE`, **kein** DB-Write (DB-Spy/Rollback).
    - externer Write auf Nicht-Collab-Doc → unverändert erfolgreich.
    - Editor-Pfad (`documents.update`) unberührt.
- **Risiko:** niedrig. **Aufwand:** ~½ Tag. **Rollback:** Guard entfernen.

### PR B1 — Stufe 1 in-process: Body-Port + Projektion + Dual-Flush + Migration HTTP-MCP/REST v1

**Ziel:** der eigentliche Fix für alle **in-process** externen Writer; CRDT wird Body-Wahrheit.

- **Projektion extrahieren (einziger Content-Writer)** — neu `src/lib/server/collaboration/body-projection.ts`:
    - `deriveContent(pmNodeOrYDoc): { content: TiptapJson; text: string }` (kapselt `yDocToProsemirrorJSON` +
      `tiptapJsonToPlainText`).
    - `persistContent(db, id, { content, text }): Promise<void>` (das `documents`-`content/text`-UPDATE).
    - `persistYState(db, id, ydoc): Promise<void>` (das `yjsDocuments`-Upsert — **denselben** Writer wie der
      `store`-Hook `hocuspocus.ts:471-481` nutzen, nicht duplizieren).
    - `mirrorYStateToDocumentContent` auf `persistContent(db, id, deriveContent(ydoc))` umstellen (verhaltensgleich).
- **Body-Command-Port (In-Process)** — neu `src/lib/server/collaboration/document-body-service.ts`:
    - `applyBodyCommand(db, documentId, mutate: (current: TiptapJson) => TiptapJson, actor): Promise<BodyChangeResult>`
        - `openDirectConnection(documentId)` → `transact`: Fragment → `current` (PM-JSON, **nie** via Markdown) →
          `mutate` → `getEditorSchema().nodeFromJSON(next)` (**validiert, wirft vor jedem Write**, C3-Test) →
          `updateYFragment(doc, fragment, pmNode, { mapping: new Map(), isOMark: new Map() })`.
        - nach `transact`, **synchron**: `persistContent` (Write-Through, C6) **und** `persistYState` (Dual-Flush,
          schließt §7-Fenster) — beide committet, bevor die Funktion zurückkehrt.
        - `finally conn.disconnect()`; Rückgabe `BodyChangeResult` = frischer Stand.
    - Strategien als reine PM-JSON-Transformer: `replaceBody`, `appendBody`, `insertAfterHeading` (nur der **neue**
      Chunk aus Markdown via `markdownToTiptapJson`).
- **Metadaten-Logik teilen (DRY, ohne Editor zu ändern)** — `recordContentUpdate(tx, id, actor, content)` aus
  `saveDocumentContent` (`documents.ts:702-803`) extrahieren: `revision`-Bump, throttled Snapshot
  (`REVISION_THROTTLE_MS`, alter Stand), `updateDocumentLinks`, Event-Emit. `saveDocumentContent` ruft sie
  fortan ebenfalls (verhaltensgleich → Editor-Regressionstest). Der neue Pfad ruft sie mit dem **bekannten**
  `content`, liest ihn **nicht** stale aus der DB.
- **Migration in-process Writer:** HTTP-MCP-Tools (`update_document`/`append`/`insert_after_heading`) und REST v1
  rufen `applyBodyCommand` + `recordContentUpdate` statt `saveDocumentContent`. RMW-Tools lesen Bestand **aus dem
  Port** (autoritativer Y.Doc), nicht aus `documents.content`. Guard aus PR A für diese Pfade entfernt (jetzt
  konsistent); stdio bleibt geguardet bis PR B2.
- **DI-Seam:** `createMcpServer(db, auth, { bodyService })` — HTTP-Route injiziert den In-Process-Service.
- **Tests:**
    - Read-your-Writes für **alle 6** kritischen Reader (§5) nach In-Process-Command.
    - Round-trip verlustfrei (C5); `content`+`state` konsistent; Dual-Flush persistiert `state` **ohne** Debounce.
    - Integration ohne/mit Session (CRDT-Merge statt Reset); `append`/`insert` bleiben in JSON.
    - **Editor-Regression:** `saveDocumentContent`-Verhalten unverändert (schnelles Tippen + paralleler Save).
- **Risiko:** mittel (`updateYFragment`/Dual-Flush = sensibelster Teil; `persistYState`-Konflikt mit dem
  debounced `store` testen — Last-Write-Wins konvergiert, aber absichern). **Aufwand:** mehrere Tage. **DB:** keine
  Migration nötig (kein neues Table).

### PR B2 — Stufe 1 out-of-process: stdio-RPC-Transport (`security:`-Label, eigener Review)

**Ziel:** stdio-MCP voll funktional ohne zweiten Hocuspocus; Guard für stdio entfällt.

- **Neu** `routes/api/internal/body-command/+server.ts` — authentifizierter interner Endpoint (Bearer `kb_…`
  des stdio-Prozesses via bestehende `validateApiKey`). Re-validiert **ACL/Capability/Published/Read-only auf
  der Body-Authority** (E5, Defense-in-Depth), ruft dann `applyBodyCommand` + `recordContentUpdate`, gibt
  `BodyChangeResult` zurück. **Kein** direkter DB-Write im Endpoint (Layering-Gate) — nur Service-Aufrufe.
- **`RemoteBodyService`** (stdio): POSTet an den Endpoint; Config `ORIMORA_API_URL` (neu) + vorhandener
  `ORIMORA_API_KEY`. `src/mcp-server/index.ts` injiziert `RemoteBodyService` in `createMcpServer`.
- **Auth-Route-Freischaltung:** `hooks.server.ts` `isApiKeyRoute` um den internen Endpoint erweitern (bewusst,
  reviewt) — oder eigene, engere Auth, die **nur** `kb_…` akzeptiert und teamgebunden prüft.
- **Tests:** stdio-Write auf Collab-Doc → Ergebnis in der **einen** Autorität (Regressionstest gegen den
  §3-Blocker, **kein** zweiter Hocuspocus); Read-your-Writes über Prozessgrenze (Folge-`get_document` frisch);
  Auth-Negativtests (fremdes Team, fehlender Scope, Read-only/Published → abgelehnt).
- **Risiko:** mittel (neue authentifizierte Fläche → `security:`-Review). **Aufwand:** ~1–2 Tage.

### Reihenfolge & Gates

PR A → PR B1 → PR B2, je grün durch CI (lint/typecheck/unit/integration/e2e/security/build) bevor der nächste
startet. Stufe 2 (Content = reine Projektion) und Stufe 3 (Editor-Body → Yjs-only, Metadaten → `body-changed`)
folgen als getrennte, separat geplante PRs mit Sign-off — **nicht** Teil dieses Plans.

> **Status (2026-06-27):** PR A + **PR B1 sind auf `dev` ausgeliefert** (HTTP-MCP + REST v1 schreiben über den
> Port; stdio bleibt geguarded). **PR B2 wird umgeordnet** — es hängt jetzt hinter der Auth-Vereinheitlichung
> (§13), weil B2s Endpoint denselben API-Key-Actor braucht.

---

## 13. Auth-Modell-Vereinheitlichung (entdeckt bei B2)

### 13.1 Problem — zwei konkurrierende Modelle für API-Key-Writes

Beim B2-Design aufgedeckt: der Code autorisiert API-Key-Writes auf **zwei** widersprüchliche Arten.

- **Modell A — „Key handelt als Owner" (MCP).** `createMcpServer` baut den Actor mit `loadUserCapabilities`
  → der Key erbt die **aktuellen** Owner-Capabilities, eingegrenzt durch Scope + accessMap.
- **Modell B — „Key = Scope" (REST v1, dokumentiert).** `requireApiOrCapability` autorisiert API-Keys nur über
  den Scope; `toServiceActor` gibt API-Keys bewusst **leere** Caps. Capability ist ein reines Cookie-Konzept.

**Der Bug:** `assertResourceAccess` wirft `NO_CAPABILITY` bei leeren Caps **unbedingt** (vor dem Owner-Bypass,
`access-control.ts:170`), und `saveDocumentContent`/der Port übergeben `{capability:'document.create'}`. Damit
laufen v1-Body-Writes per API-Key real in 403 — v1 ist **weder** sauber A **noch** B, sondern kaputt. Schlimmer:
Modell B ist eine **Eskalation** — ein write-scoped Key schreibt auch dann, wenn sein Owner die Capability nicht
(mehr) hat (stale privilege via Key).

### 13.2 Entscheidung E6 — auf Modell A vereinheitlichen

**Eine Regel:** _Scope = Credential-/Transport-Auth (Route-Ebene). Capability + ACL = Domänen-Auth (Service-
Ebene, über den Actor)._ Überall wo ein `kb_`-API-Key autorisiert wird, bauen wir den Actor mit geladenen
Owner-Caps (`serviceActorForApiKey`); die Route prüft den Scope; die Services erzwingen Capability+ACL
einheitlich. Damit gilt für **jeden** API-Key-Write: `Scope ∩ Owner-Capabilities(jetzt) ∩ accessMap ∩
Resource-ACL` — ein Key kann nie mehr als sein Owner aktuell darf. Modell A ist strikt sicherer als B
(korrektes Revocation, keine stale/scope-Eskalation) und vereinheitlicht MCP/v1/B2 auf **einem** Modell.

Bestätigte Detail-Entscheidungen:

- **F-04-002 bleibt zu:** der Capability-Check für **Cookie**-Caller bleibt an der Route (Defense-in-Depth);
  die Service-Ebene kommt zusätzlich dazu. Kein Aufweichen des Audit-Fixes.
- **Scope-Grenze:** nur `kb_`-API-Keys. Folder-Share-Tokens und SCIM bleiben unangetastet (§13.5).
- **Reihenfolge:** Auth-Vereinheitlichung **vor** B2 (Fundament zuerst).
- **Perf:** Caps werden **on-demand nur bei mutierenden Ops** geladen (nicht bei Reads) — der ADR-0004-Pfad,
  keine Read-Path-Regression.

### 13.3 Trade-off E7 — und sein Escape (Ownership-Transfer, ans Ende)

Modell A koppelt die Key-Macht an die **aktuellen** Owner-Capabilities: Owner-Herabstufung entzieht den Keys
sofort die entsprechende Macht. Das ist **korrektes Revocation-Verhalten** (Sicherheitsgewinn), bricht aber
Integrationen, deren Key-Owner die zum Scope passende Capability nicht (mehr) hat. **Muss dokumentiert werden**
(Changelog + Doku + ADR).

**Escape:** ein **proaktiver, auditierter Ownership-Transfer** für API-Keys (Key auf einen geeigneten Owner
übertragen), mit allen Sicherheitsmaßnahmen — **Double-Opt-in** (aktueller Owner/Admin initiiert, neuer Owner
akzeptiert), Audit-Log, kein Secret-Leak (Secret bleibt, nur der Owner/Caps-Bezug wechselt), optional Re-Scope
beim Transfer. Als **eigener PR am Ende des Plans**.

> **Kritische Einordnung:** Der Ownership-Transfer ist die pragmatische Linderung. Der _eigentliche_
> architektonische Antwort für owner-unabhängige Integrationen ist ein **Service-Account / Team-owned-Key**-
> Konzept (Key gehört dem Team, nicht einer Person). Das ist ein größeres Feature und bewusst **nicht** Teil
> dieses Plans — nur als Zielbild notiert.

### 13.4 Sequenzierter Plan

1. **Scout (read-only, zuerst):** vollständige Karte aller `kb_`-Schreibflächen — jede `/api/v1/*`-Route, jede
   `requireApiOrCapability`/`toServiceActor`-Stelle, welche Services capability-gaten. Liefert eine
   endpoint-by-endpoint Migrations-Liste zum **Sign-off vor Code**.
2. **PR „auth-unify" (Fundament, `security:`):** `serviceActorForApiKey`-Helper; `createMcpServer` darauf
   refaktoriert (DRY); **alle** v1-Endpoints auf geladene Owner-Caps; Scope-Checks bleiben; **ADR 0005**
   dokumentiert das eine Modell und supersedet den betroffenen Teil von ADR 0004. Voll-Matrix Deny-Tests pro
   Endpoint (kein Scope→403, accessMap-restricted→403, Owner ohne Cap→403, fremdes Team→404, Cookie-Viewer kann
   nicht schreiben — F-04-002). Fixt zugleich den v1-Body-Write aus B1 (3a) korrekt.
3. **PR B2:** stdio-RPC-Endpoint auf dem etablierten Modell (nutzt `serviceActorForApiKey`).
4. **`/security-review`** über den gesamten Branch.
5. **PR „apikey-ownership-transfer":** der Escape aus E7 (Double-Opt-in, Audit, Sicherheitsmaßnahmen) +
   Doku/Changelog des Trade-offs.

**Execution-Risiko (kritisch):** die Breite der v1-Änderung kann F-04-002/IDOR wieder aufreißen — deshalb
Scout + Per-Endpoint-Test-Matrix + Security-Review als harte Gates, kein „großer Wurf in einem Commit".

### 13.5 Spätere Untersuchung (dokumentiert, nicht in diesem Plan)

- **Folder-Share-Tokens** (`canReadAttachment`, publishedOnly) und **SCIM-Tokens** sind **eigene Credential-
  Klassen** mit eigener Auth — sehr wahrscheinlich zu Recht eigene Modelle, **nicht** in Modell A zu zwingen.
  Separat prüfen, ob ihre Autorisierung kohärent ist; hier bewusst ausgeklammert.
- **v1 ist nach der Vereinheitlichung vollständig Modell A** (Body **und** rename/publish/delete) — das frühere
  „halbgar"-Risiko (Mischverhältnis innerhalb v1) ist damit aufgelöst, nicht vertagt.
