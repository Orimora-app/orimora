# Security-Audit: API-Keys handeln als ihr Besitzer (Lese-Pfade)

- **Datum:** 2026-12-11
- **Typ:** Fokussiertes Security-Audit aller per API-Key erreichbaren Pfade, ausgelöst durch die
  Frage „Kann ein eingeschränkter Nutzer über einen Key mehr Zugriff erteilen, als er selbst hat?“.
  Lesend, plus Fixes.
- **Scope:** `/api/v1/**`, `/uploads/attachments/**`, `/api/attachments.upload`,
  `/api/internal/body-command`, MCP (`/api/mcp`, alle Werkzeuge und Resources), dazu die
  Sammlungslisten der Cookie-Oberflächen. Stand: `dev` nach `3a24e64`.
- **Ergebnis:** Ein HIGH (Broken Access Control beim Lesen über die REST-API), ein MEDIUM, zwei
  LOW. Alle behoben, jeder Fix mit einem Test, der ohne ihn scheitert. Der betroffene Code ist in Produktion ausgeliefert (zuletzt `v0.1.0-beta.30`).

---

## Regel, gegen die geprüft wurde

`policies/CLAUDE.md`, „API-Key-Scope“: Ein Key darf nie mehr als sein Besitzer. Die Zugriffsliste
des Keys (`restrictedMode`, Sammlungs- und Dokument-Scopes) **schränkt ein**; sie wird zusätzlich
zu den Rechten des Besitzers geprüft, nicht statt ihrer. Ein Key ohne eingeschränkten Modus hat
eine leere Liste und gilt dort als „alles im Team“. Wer nur die Liste prüft, gibt einem solchen
Key deshalb Zugriff auf eingeschränkte Sammlungen, von denen der Besitzer ausgeschlossen ist.

MCP wurde dafür im Audit A3 (A3-H-14) gehärtet. Die REST-API nicht.

## Prüffall

Team mit einer eingeschränkten Sammlung. Ein Mitglied (Gruppe Editors) hat darauf keinen Zugriff
und erstellt sich selbst einen Key mit allen Scopes und ohne Sammlungs-Einschränkung. Erwartung:
Der Key erreicht in dieser Sammlung nichts.

## Findings

### AK-H-1 (HIGH) — REST-API liefert Dokumente eingeschränkter Sammlungen an Keys ausgeschlossener Mitglieder — **GEFIXT**

`GET /api/v1/documents/:id` und `GET /api/v1/documents` prüften für Key-Aufrufer nur die
Zugriffsliste des Keys. Der Kommentar im Code sagte es ausdrücklich („API-key callers are bounded
by their access-map“), in der Liste stand `const access = apiKey ? undefined : {…}`. Mit
`format=markdown` lieferte die Liste den vollen Text, auch über `updatedSince`.

Ausnutzbar von jedem Teammitglied mit dem Recht `developer.api_key`, ohne weitere Voraussetzung.
Schreiben, Löschen, Wiederherstellen und der ZIP-Export waren nicht betroffen: Diese Pfade laufen
über Services, die den Akteur prüfen.

**Fix:** Beide Handler wenden das Lesemodell des Besitzers für jeden Aufrufer an
(`canReadDocument` bzw. das `access`-Prädikat in der Query), die Key-Liste zusätzlich. `PATCH`
prüft die Lesbarkeit jetzt vor der Markdown-Verlustprüfung, die sonst die Knotentypen eines
fremden Dokuments nennt. Test: `src/routes/api/v1/documents/owner-access.test.ts`.

### AK-M-1 (MEDIUM) — Bilder eingeschränkter Dokumente über Keys abrufbar — **GEFIXT**

`canReadAttachment` gab die Bytes frei, sobald ein Dokument, das die URL referenziert, für den
**Key** lesbar war. Der Besitzer wurde nicht geprüft. Voraussetzung ist die Kenntnis der
Bild-URL (zufälliger Dateiname).

**Fix:** Zusätzlich `canReadDocument` für den Besitzer auf dem referenzierenden Dokument.

### AK-L-1 (LOW) — Namen eingeschränkter Sammlungen in Listen sichtbar — **GEFIXT**

`GET /api/v1/collections`, `GET /api/v1/collections/:id`, `GET /api/collections.list`, MCP
`list_collections` und die Collection-Resource sowie die Einstellungsseiten Entwickler, Zugriff
und Vorlagen listeten alle Sammlungen des Teams. Die Seitenleiste filterte bereits.

**Fix:** `listCollectionsVisibleTo` (Service) für alle Nicht-Admin-Listen; die Einzelabfrage
prüft `canAccessCollection`.

### AK-L-2 (LOW) — Webhook-Liste ohne Rechteprüfung; MCP-Bild-Upload ohne Besitzer-Prüfung — **GEFIXT**

- `GET /api/v1/webhooks` lieferte Namen und Ziel-URLs aller Team-Webhooks an jeden angemeldeten
  Aufrufer, auch an Ordner-Freigabe-Tokens. In der Oberfläche braucht das `developer.webhook`.
  Keine Secrets betroffen. **Fix:** dieselbe Capability an der Route.
- MCP `upload_image` prüfte nur die Key-Liste und hängte ein Bild auch an ein Dokument, das der
  Besitzer nicht bearbeiten darf. Nichts wurde gelesen. **Fix:** `ownerWriteRefusal`
  (`mcp/owner-access.ts`), wie in der REST-Route.
- `POST /api/v1/documents` in eine nicht beschreibbare Sammlung antwortete mit 500 statt 403
  (der Service verweigerte korrekt). **Fix:** `mapAppError`.

## Was geprüft und in Ordnung ist

- **MCP:** 17 der 22 Werkzeuge und beide Resources gegen den Prüffall, über den echten
  Werkzeug-Pfad (`src/lib/server/mcp/mcp-owner-access.test.ts`): Suchen, Listen, Lesen, Ändern,
  Anhängen, Patchen, Taggen, Löschen, Verschieben hinein und heraus, Kopieren, Anlegen,
  Bild-Upload. Bis auf `upload_image` (oben) war alles dicht. Nicht gegen den Prüffall getestet,
  nur gelesen: `list_tags`, `remove_tags`, `restore_document`, `quick_capture`, `journal_append`.
- **Rechte vergeben:** Ein Key bekommt keinen ausdrücklichen Zugriff auf eine Sammlung, auf die
  der Aussteller keinen hat (L-4). Die Prüfung liegt jetzt an einer Stelle
  (`services/api-key-grants.ts`) für das Ändern und das Anlegen eines Keys.
- **Capabilities:** `requireApiOrCapability` lädt die aktuellen Rechte des Besitzers pro Anfrage.
- **Anlegen in einer Sammlung:** `assertCollectionWritableFor` im Service (OC-6).

## Empfehlungen

1. **Einordnung für Betreiber:** Auf Instanzen mit eingeschränkten Sammlungen konnten Mitglieder
   mit `developer.api_key` deren Dokumente über die REST-API lesen. Ob das geschah, zeigt kein
   Log sicher: Lesezugriffe über `/api/v1` werden nicht auditiert. In den Release-Notes nennen.
2. **Gate:** Ein Lint-Gate wie `lint:published-only` für „v1-Leser ohne Besitzer-Prüfung“ würde
   diese Klasse künftig am Merge abfangen. Nicht umgesetzt; die Tests oben halten den Stand.
3. **Modell-Triage:** AK-H-1 und der Prüffall gehören in jedes künftige Audit der API-Fläche
   (Opus bzw. das stärkste verfügbare Modell).

## Nachtrag: Verwaltung bestehender Keys (Lebenszyklus)

Geprüft wurde, was mit einem Key geschieht, wenn sich die Rechte seines Besitzers, seine
Freigaben oder die Sammlungen ändern. Zur Laufzeit folgt der Key jeder Änderung sofort (er
erreicht die Schnittmenge aus eigener Freigabe und aktuellem Recht des Besitzers). Die
Befunde betreffen das **Ändern** eines Keys, das bis dahin keine gemeinsame Schicht hatte.

### AK-M-2 (MEDIUM) — Ordner-Freigabe-Token ließ sich auf „uneingeschränkt" stellen — **GEFIXT**

Das Token einer Ordner-Freigabe stand in der Key-Liste; `apiKeys.setRestrictedMode` nahm es an.
Danach las das extern verteilte Token alle veröffentlichten Dokumente im Zugriff des Besitzers.
Fix: Freigabe-Tokens (`publishedOnly`) sind in der Key-Verwaltung nicht editierbar (409), nur
widerrufbar; die Rechte-Seite listet sie nicht.

### AK-M-3 (MEDIUM) — Key ändern ohne Capability und ohne erneute Bestätigung — **GEFIXT**

`setRestrictedMode`, `setCollectionScopes`, `setDocumentOverride` und `removeDocumentOverride`
verlangten nur eine Sitzung, während das Anlegen `developer.api_key` und Step-up verlangt. Wer
die Capability verloren hatte, konnte bestehende Keys weiter aufweiten. Fix: alle Wege laufen
über `services/api-key-management.ts` (Capability) und `requireKeyManagementContext` (Step-up).

### AK-L-3 (LOW) — Veraltete Freigaben blockierten das Speichern und lebten still wieder auf — **GEFIXT**

Verlor der Besitzer den Zugriff auf eine freigegebene Sammlung (oder wurde sie gelöscht), blieb
die Freigabe gespeichert. Die Rechte-Seite schickte sie bei jedem Speichern mit und bekam 403
bzw. 400; kam der Zugriff zurück, galt die alte Freigabe wieder. Fix: `describeKeyCollectionAccess`
trennt geltende von nicht mehr verfügbaren Freigaben (nur als Anzahl, ohne Namen), das nächste
Speichern entfernt sie.

### AK-L-4 (LOW) — Moduswechsel wirkte über MCP bis zu 60 s verzögert — **GEFIXT**

`setRestrictedMode` leerte den MCP-Access-Map-Cache nicht. Fix: der Dienst leert ihn nach jeder
Änderung.

### AK-L-5 (LOW) — Dokument-Ausnahme ohne Grant-Prüfung — **GEFIXT**

`setDocumentOverride` prüfte nur die Team-Zugehörigkeit des Dokuments. Die Laufzeit blockte den
Zugriff, die gespeicherte Ausnahme war aber weiter als ihr Aussteller. Fix: nur für Dokumente,
die der Aussteller lesen kann; sonst Antwort wie bei einem fehlenden Dokument.

### AK-L-6 (LOW) — Eingeschränkter Key legte außerhalb seiner Freigaben an — **GEFIXT**

Ein eingeschränkter Key legte über `POST /api/v1/collections` eine Sammlung an, die er danach
nicht erreichte; MCP `create_document` ohne `collectionId` prüfte die Freigabeliste nicht. Fix:
ein auf Sammlungen begrenzter Key legt keine Sammlung und kein Dokument ohne Sammlung an
(`mcp/mcp-limited-key.test.ts`).

### Ursache und strukturelle Abhilfe

AK-H-1 entstand, weil jede Route und jedes MCP-Werkzeug die Zugriffsliste des Keys selbst
auswertete und danach selbst an das Besitzerrecht denken musste (rund 35 Stellen in 11
Dateien). Abhilfe: `services/api-key-reach.ts` entscheidet beides gemeinsam; alle Stellen
fragen dieses Modul, und `lint:api-key-boundary` sperrt den direkten Zugriff auf die
Zugriffsliste. Damit ist auch Empfehlung 2 (Gate) umgesetzt.

### Offen

- **AK-I-1 (INFORMATIONAL):** Dokumente einer soft-gelöschten Sammlung behielten ihre Zuordnung
  und blieben per Key, Suche und Direktlink lesbar, obwohl der Löschdialog das Gegenteil zusagte.
  **GEFIXT:** `deleteCollection` löst die Zuordnung in derselben Transaktion. Eine eingeschränkte
  Sammlung, auf die noch ein Dokument verweist (auch im Papierkorb), wird nicht gelöscht (409):
  Dokumente ohne Sammlung sind teamweit lesbar, das Lösen würde sie öffnen. Migration 0108 zieht
  den Altbestand nach und stellt gelöschte eingeschränkte Sammlungen mit Dokumenten wieder her.
  Tests: `services/collections.test.ts`, `routes/api/collections.delete.test.ts`.
- **AK-I-2 (INFORMATIONAL):** Eine Ordner-Freigabe hängt am fortbestehenden Zugriff ihres
  Erstellers (Folge von AK-H-1); die Oberfläche wies darauf nicht hin. **GEFIXT:** Der
  Freigabe-Dialog nennt die Bedingung (`folder_share_published_only_note`, EN und DE).

Tests: `services/api-key-management.test.ts`, `routes/api/apiKeys.management.routes.test.ts`.
Gate: `lint:api-key-boundary`.
