# Embeds jenseits der festen Allowlist

**Datum:** 2026-09-11 · **Status:** Stufe 1 umgesetzt, Stufe 2 umgesetzt, Stufe 3 offen (dieses Dokument)

## 1. Ausgangslage

`resolveEmbedUrl` kannte bis heute drei Anbieter: YouTube, Vimeo, Figma. Alles andere
scheiterte mit „Unsupported link". Für eine Team-Wissensdatenbank ist das zu eng — Nutzer
wollen Loom-Aufnahmen, Miro-Boards, Google-Präsentationen und beliebige Fundstücke ablegen.

Die naheliegende Antwort („dann erlaube halt jede URL") ist falsch. Ein `<iframe>` lädt
fremden Code im Kontext unserer Seite. In einem Dokument mit mehreren Schreibberechtigten
heißt das: Eine Kollegin kann allen anderen fremden Code unterschieben, der Top-Level-
Navigation auslösen darf. Das aktuelle `blockEmbed` setzt zudem **kein** `sandbox`-Attribut
und ein großzügiges `allow="… clipboard-write; encrypted-media; web-share"`. Bei drei
kuratierten Anbietern ist das vertretbar, bei beliebigen Origins nicht.

Daraus die Staffelung: mehr kuratierte Anbieter (Stufe 1), eine iframe-freie Karte für alles
Übrige (Stufe 2), und erst danach — falls der Bedarf real wird — eine vom Instanz-Admin
erweiterbare Allowlist (Stufe 3).

## 2. Stufe 1 — mehr Anbieter (umgesetzt, Commit 3e6eba3)

Sechs zusätzliche Anbieter, jeweils auf die dokumentierte Embed-Form normalisiert statt auf
die URL, die der Nutzer zufällig kopiert hat:

| Anbieter | Eingabe                            | Ergebnis                  |
| -------- | ---------------------------------- | ------------------------- |
| Loom     | `/share/<id>`                      | `/embed/<id>`             |
| Miro     | `/app/board/<id>`                  | `/app/live-embed/<id>`    |
| Spotify  | `/<typ>/<id>`                      | `/embed/<typ>/<id>`       |
| CodePen  | `/<user>/pen/<hash>`               | `/<user>/embed/<hash>`    |
| Canva    | `/design/<id>/view`                | `/design/<id>/view?embed` |
| Google   | veröffentlichte bzw. Vorschau-URLs | unverändert               |

Zwei Details, die aus der Anbieter-Dokumentation kamen und aus dem Gedächtnis falsch gewesen
wären: CodePens Copy-Paste-Einbettung braucht ein zusätzliches `<script>`, deshalb zielt der
Resolver auf die skriptfreie `/embed/`-URL. Und Google lässt nur veröffentlichte oder
Vorschau-URLs in einem Frame zu, weshalb ein `/edit`-Link abgewiesen statt als toter Rahmen
eingefügt wird.

`EMBED_FRAME_ORIGINS` und die CSP sind mitgewachsen; der Pin-Test aus `embed-url.test.ts`
erzwingt das in beide Richtungen.

## 3. Stufe 2 — Link-Karte statt iframe (umgesetzt)

Für jede URL, die `resolveEmbedUrl` nicht kennt, entsteht eine `linkCard`: Titel, Beschreibung
und Domain, gespeist aus dem bestehenden, SSRF-geschützten `/api/urls.unfurl`. Sie führt
keinen fremden Code aus und braucht deshalb keine Allowlist.

**Bewusst ohne Vorschaubild.** `img-src` ist `'self' data: blob:`. Ein `og:image` von fremder
Domain würde von der CSP blockiert — exakt die Falle, die `frame-src: 'none'` beim Embed
gestellt hat (Commit a3cd4c0). `img-src` auf `https:` zu öffnen würde jede Karte zu einem
Tracking-Pixel für die verlinkte Seite machen: Der Zielserver erführe IP, User-Agent und
Zeitpunkt jedes Lesers, ohne dass jemand den Link angeklickt hat. Ein Thumbnail braucht daher
zuerst einen serverseitigen Bild-Proxy (siehe § 5).

**Markdown-Vertrag.** Die Karte serialisiert als `[titel](url "orimora:card")`. `url` und
`title` sind Vertragsdaten und überleben den Roundtrip; `description` und `siteName` sind ein
jederzeit neu holbarer Cache und werden nicht durch Markdown getragen. Deshalb stehen sie
auch nicht in `CONTENT_ATTRIBUTES` des Fidelity-Guards — sonst meldete jedes Dokument mit
einer Karte `lossy` und blockierte MCP-Schreibzugriffe.

## 4. Stufe 3 — admin-konfigurierbare Allowlist (offen)

### 4.1 Wann das gebaut werden sollte

Erst wenn Stufe 1 und 2 den Bedarf nachweislich nicht decken. Die Karte fängt den
Normalfall („ich will das hier sichtbar haben") ab; Stufe 3 richtet sich an den Fall, dass eine
Instanz eine interne Anwendung einbetten will, die wir nicht kennen dürfen — ein selbst
gehostetes Grafana, ein internes Wiki, eine Firmen-Videoplattform. Für ein self-hosted Produkt
ist genau das ein plausibler Wunsch, und die Vertrauensentscheidung gehört dann dorthin, wo
das Risiko getragen wird: zum Instanz-Admin.

### 4.2 Entwurf

**Speicherort.** `app_settings` (instanzweite Key/Value-Tabelle, `key` = `embed.extra_origins`,
`value` = JSON-Array von Origins). Bewusst nicht `teams.preferences`: Die CSP ist ein
Server-weiter Antwort-Header, kein Team-Attribut. Ein Team darf nicht die Sicherheitsgrenze
eines anderen Teams verschieben.

**Validierung beim Speichern.** Nur `https://host[:port]`, kein Pfad, kein Wildcard, keine
privaten oder link-local Hosts. Dieselbe Prüfung, die `assertSafeUnfurlUrl` fährt, ist hier
wiederverwendbar. Fail-closed: Was nicht eindeutig parst, wird abgelehnt.

**CSP zur Laufzeit.** `frame-src` steht in `svelte.config.js` und ist damit Build-Zeit.
SvelteKit liefert die CSP für SSR-Seiten als **Antwort-Header**, der in `securityHandle`
augmentierbar ist. Dieses Muster wurde in diesem Repo bereits gebaut (Commit 27aca4c, für
`form-action` beim OAuth-Consent) und funktionierte. Es wurde später abgerissen, weil
`form-action` über **Redirect-Ketten** geprüft wird und Anthropics Callback mehrere Hops
bekam — dieses Problem hat `frame-src` nicht, es prüft die geladene Frame-URL.

Wichtig: Der Header darf nur **erweitert**, nie ersetzt werden, sonst geht die von SvelteKit
injizierte Nonce für Inline-Skripte verloren und die Hydration bricht. Der bestehende
Kommentar in `hooks.server.ts:471` hält genau das fest.

**Sandbox.** Admin-hinzugefügte Origins bekommen ein `sandbox`-Attribut. Die kuratierten
Anbieter können vorerst ohne bleiben (Bestandsverhalten), neue nicht. Achtung bei der
Kombination `allow-scripts allow-same-origin`: Sie hebt die Sandbox für gleichherkünftige
Inhalte praktisch auf. Da eingebettete Origins per Definition fremd sind, ist das hier
vertretbar, gehört aber explizit begründet und getestet.

**UI.** Settings → Admin, Liste der zusätzlichen Origins mit Hinzufügen/Entfernen, plus ein
unmissverständlicher Hinweis, was das Erlauben eines Origins bedeutet.

### 4.3 Was dabei schiefgehen kann

- **Der Pin-Test bricht.** `embed-url.test.ts` erzwingt heute, dass `svelte.config.js` exakt
  `EMBED_FRAME_ORIGINS` entspricht. Mit Laufzeit-Origins gilt das nur noch für die Basismenge;
  der Test muss auf „Basis ⊆ CSP" umgestellt werden, ohne seine Schutzwirkung zu verlieren
  (insbesondere die Sperre gegen ein zurückkehrendes `'none'`).
- **Ein Admin trägt einen Origin ein, der Top-Level-Navigation auslöst.** Dagegen hilft nur
  die Sandbox, nicht die Allowlist.
- **Kein Feedback bei Tippfehlern.** Ein falscher Origin führt wieder zum stillen leeren
  Kasten. Die Admin-Oberfläche sollte den eingetragenen Origin gegen eine Testeinbettung
  prüfen können.

### 4.4 Aufwand

Rund 90 Minuten reine Umsetzung, plus CI. Sicherheitsrelevant, also mit Kritiker-Durchlauf
und vorher Sign-off auf diesen Entwurf (siehe Projektregel für XL/sicherheitskritische
Features).

## 5. Folgearbeit unabhängig von Stufe 3

- **Bild-Proxy für Link-Karten.** Vorschaubilder serverseitig holen, prüfen, verkleinern und
  unter `/uploads/` ausliefern, damit sie unter `img-src 'self'` fallen. Braucht Größenlimit,
  Cache-Strategie und Anbindung an die bestehende Attachment-GC.
- **`sandbox` für bestehende Embeds.** Nachrüsten und gegen die sechs neuen Anbieter testen;
  YouTube und Vimeo brauchen mindestens `allow-scripts allow-presentation`.
- **i18n.** Die Slash-Command-Einträge für Blöcke (`embed`, `mermaid`, …) sind hartkodiertes
  Englisch, während die AI-Einträge daneben über Paraglide laufen. Eigener Schuldposten,
  nicht Teil dieses Pakets.
- **Figma-Origins vereinheitlichen.** `resolveEmbedUrl` gibt für Figma `url.toString()` zurück,
  während die Anbieterprüfung `www.` vorher entfernt. Deshalb sind drei Figma-Origins in der
  CSP statt einem. Eine Kanonisierung auf `embed.figma.com` wäre sauberer, ändert aber
  Bestandsverhalten und braucht eine Migration bestehender Dokumente.
