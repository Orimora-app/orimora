> 🇩🇪 Deutsch · [🇬🇧 English](KNOWN_LIMITATIONS.md)

> _Maßgeblich ist die englische Fassung; diese Übersetzung kann ihr hinterherhinken._

# Bekannte Einschränkungen

Ehrliche, aktuelle Einschränkungen für die Closed Beta. Keine davon ist geheim;
sie offenzulegen ist Teil des Vertrauensmodells. Siehe [ROADMAP.md](ROADMAP.md)
für die Reifegrade und [BACKUP.md](BACKUP.md) für die Datensicherheit.

## Deployment & Betrieb

- **Server-gehostet, nicht local-first.** Orimora läuft als Server-Anwendung
  (PostgreSQL + Redis + Node). Ihre Datensouveränität ergibt sich aus
  **Self-Hosting + offenem Markdown-Export + AGPL**, nicht aus lokalem/
  offline-first Speicher. Das Obsidian-Plugin ist das clientseitige,
  lokal-orientierte Element.
- **Single-Node-Annahmen.** Hintergrund-Worker und Echtzeit-Kollaboration setzen
  eine App-Instanz pro Deployment voraus; horizontale Skalierung ist ungetestet.
- **Backups liegen in Ihrer Verantwortung.** Restore ist dokumentiert
  ([DISASTER-RECOVERY.md](DISASTER-RECOVERY.md)); legen Sie ein DB-Backup an,
  bevor Sie destruktive Migrationen anwenden.

## Import / Export

- **Synchroner Export/Import.** Exporte und Importe laufen innerhalb des Requests
  (kein Job-Queue-Polling). Sehr große Sammlungen können langsam sein; das ist für
  die Beta akzeptabel.

## KI

- **Inhalte werden an den von Ihnen konfigurierten Provider gesendet.** Das
  Aktivieren von KI sendet Dokumentinhalte/Prompts an Ihren gewählten
  OpenAI-kompatiblen Endpunkt. Es gibt keine von Orimora betriebene KI. Siehe
  [PRIVACY.md](PRIVACY.md).
- **MCP-Tools laufen mit den Berechtigungen des Aufrufers** (zweistufige
  Autorisierung) — sie sind keine autonomen Agenten und haben keinen erhöhten/
  Dateisystem-Zugriff, aber ein API-Key, den Sie ausgeben, kann das tun, was seine
  Scopes erlauben. Vergeben Sie Key-Scopes eng.

## Integrationen / Plugins

- **Obsidian:** beta; nicht im Community-Registry — Installation aus dem Quellcode.
- **WordPress (v0.2.0):** eine Ordner-Freigabe pro Site; Mapping über eine
  JSON-Textarea; Import ist synchron; ein erneut importiertes Bild erzeugt eine
  **neue** Mediendatei (die alte wird verwaist — eine WordPress-Eigenart).
- **Kirby (v0.1.0, preview):** die Sync-Engine ist unit-getestet, aber die
  **Panel-UI ist noch nicht gegen eine laufende Kirby-Instanz verifiziert**; flacher
  Seitenbaum (noch keine Verschachtelung); Bilder bleiben absolute URLs (noch kein
  lokaler Sideload); voller Pull bei jedem Sync.
- **n8n-Node (experimental):** noch nicht im n8n-Registry.
- Integrations-UI-Labels für „experimental/beta" und KI-Offenlegung sind derzeit
  **nur dokumentationsbasiert**; In-App-Badges/Dialoge sind eine geplante UX-Aufgabe.

## UX / Funktionen

- **Revision-Diff-UX** ist funktional, wird aber noch poliert (Vorher-/
  Nachher-Rendering, Lesbarkeit großer Dokumente).
- **Mobil:** die App zielt auf 375 px und mehr; einige admin-lastige Bildschirme
  sind auf einem größeren Viewport am besten.

## Repository / Historie

- **Git-Historie** stammt aus der Zeit vor der Umbenennung in „Orimora" und vor der
  Überarbeitung des Publishings; ältere Commits können auf frühere Namen verweisen.
  Die Historie wird **nicht** umgeschrieben (das würde einen Force-Push erfordern).
  Der aktuelle Baum ist sauber.

## Sicherheits-Randnotizen (verfolgt)

- Der Kirby-Panel-Build zieht `esbuild@0.25.x` über kirbyup, getrennt vom an die
  App gepinnten `0.28.x` — in den nächsten Sicherheitsdurchgang eingeplant.

---

_Etwas gefunden, das hier nicht aufgeführt ist? Bei Sicherheitsproblemen siehe
[SECURITY.md](SECURITY.md); ansonsten eröffnen Sie eine Diskussion/ein Issue._
