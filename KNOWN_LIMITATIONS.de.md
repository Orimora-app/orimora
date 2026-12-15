> 🇩🇪 Deutsch · [🇬🇧 English](KNOWN_LIMITATIONS.md)

> _Maßgeblich ist die englische Fassung; diese Übersetzung kann ihr hinterherhinken._

# Bekannte Einschränkungen

Ehrliche, aktuelle Einschränkungen für die Open Beta. Keine davon ist geheim;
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
- **Off-site-Backups über SFTP prüfen den Host-Key des Servers nicht.** Backups werden
  verschlüsselt, bevor sie den Host verlassen, und sind unterwegs nicht lesbar. Ein
  Angreifer im Netzpfad könnte aber das SFTP-Passwort mitlesen oder Backups verwerfen.
  Ziele über WebDAV und Backblaze B2 nutzen TLS und sind nicht betroffen.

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
- **WordPress (beta):** eine Ordner-Freigabe pro Site; Import ist synchron; ein
  erneut importiertes Bild erzeugt eine **neue** Mediendatei (die alte wird
  verwaist — eine WordPress-Eigenart).
- **Kirby (beta):** flacher Seitenbaum (noch keine Verschachtelung); ein Refresh
  holt jedes Mal die gesamte Freigabe neu (noch kein inkrementeller Pull).
- **n8n-Node (experimental):** noch nicht im n8n-Registry.
- Integrations-UI-Labels für „experimental/beta" und KI-Offenlegung sind derzeit
  **nur dokumentationsbasiert**; In-App-Badges/Dialoge sind eine geplante UX-Aufgabe.

## Bearbeiten

- **Bearbeiten braucht eine WebSocket-Verbindung.** Der Editor bleibt
  schreibgeschützt, bis die Live-Verbindung zum Server steht. Hinter einem Proxy
  oder einer Firewall, die WebSocket-Upgrades blockiert, lassen sich Dokumente
  lesen, aber nicht bearbeiten.
- **Text, der ohne Verbindung getippt wird, liegt nur im offenen Tab.** Er wird
  übertragen, sobald die Verbindung wieder steht. Wird der Tab vorher geschlossen
  oder neu geladen, geht er verloren; eine lokale Zwischenspeicherung gibt es
  noch nicht.
- **Ein Dokument, dessen gespeicherten Inhalt der Editor nicht umwandeln kann,
  ist schreibgeschützt.** Das kann Inhalte betreffen, die älter sind als eine
  Änderung am Editor-Format. Es wird nie durch ein leeres Dokument ersetzt.
  Admins finden solche Dokumente unter **Einstellungen → Dashboard → Dokumente,
  die der Editor nicht öffnen kann**; die Reparatur ist vorerst Handarbeit.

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

## Anmeldung und Wiederherstellung

- **Das erste Konto braucht den Betreiber.** Solange es kein Konto gibt, gehen
  Anmeldelinks nur an die Adresse aus `INITIAL_ADMIN_EMAIL`; ohne diese Variable
  entsteht das erste Konto mit `scripts/login-link.mjs` im Container. Einen
  Einrichtungsassistenten im Browser gibt es bewusst nicht: Mit ihm könnte der
  erste Besucher die Instanz für sich beanspruchen.
- **Ein verlorener zweiter Faktor des Eigentümers braucht den Server.** Andere
  Admins können den zweiten Faktor des Team-Eigentümers nicht zurücksetzen. Der
  Eigentümer und der einzige Admin eines Teams stellen den Zugang mit
  `scripts/reset-mfa.mjs` im Container wieder her.
- **Google, Microsoft und Single Sign-on fragen den Authenticator-Code von
  Orimora nicht ab.** Ein Passkey ebenfalls nicht. Der zweite Faktor dieser
  Anmeldungen ist der des Anbieters (oder der Passkey selbst). Wo das wichtig
  ist, erzwingen Sie MFA beim Anbieter.

## Sicherheits-Randnotizen (verfolgt)

- Der Kirby-Panel-Build zieht `esbuild@0.25.x` über kirbyup, getrennt vom an die
  App gepinnten `0.28.x` — in den nächsten Sicherheitsdurchgang eingeplant.

---

_Etwas gefunden, das hier nicht aufgeführt ist? Bei Sicherheitsproblemen siehe
[SECURITY.md](SECURITY.md); ansonsten eröffnen Sie eine Diskussion/ein Issue._
