> 🇩🇪 Deutsch · [🇬🇧 English](ROADMAP.md)

> _Maßgeblich ist die englische Fassung; diese Übersetzung kann ihr hinterherhinken._

# Roadmap & Stabilität

Orimora befindet sich in der **Closed Beta**. Diese Seite setzt Erwartungen:
welche Funktionen solide sind, welche sich noch bewegen und was als Nächstes
kommt. Sie ist das öffentlich zugängliche Gegenstück zum internen
`PROJECT_PLAN.md`.

## Stabilitätsstufen

| Stufe            | Bedeutung                                                                                                                                                   |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **stable**       | Funktioniert; API-/Datenform bricht nicht ohne Deprecation + Migration. Sicher, sich darauf zu verlassen.                                                   |
| **beta**         | Funktioniert und ist getestet, aber API/UX können sich noch ändern; Edge Cases können auftauchen.                                                           |
| **experimental** | Nutzbar, aber jung — rechnen Sie mit rauen Kanten, Breaking Changes, eingeschränkten Tests. Probieren Sie es; setzen Sie aber noch keine Produktion darauf. |
| **preview**      | Konzipiert/teilweise gebaut; noch **nicht** allgemein nutzbar.                                                                                              |
| **deprecated**   | Zur Entfernung vorgesehen; ein Ersatz existiert.                                                                                                            |

> Gesamter Produktstatus: **beta**. Selbst „stable"-Funktionen tragen den
> üblichen Closed-Beta-Vorbehalt — legen Sie Backups an (siehe
> [BACKUP.md](BACKUP.md)).

## Funktionsreife

_Initiale Übersicht zur Öffnung des Repos — wird im Verlauf der Beta verfeinert._

| Bereich                                                     | Stufe            | Anmerkungen                                                        |
| ----------------------------------------------------------- | ---------------- | ------------------------------------------------------------------ |
| Dokumente, Editor (TipTap), Sammlungen, Tags                | **stable**       | Kern.                                                              |
| Suche (PostgreSQL FTS)                                      | **stable**       | Lokal; kein Egress.                                                |
| Auth: Sitzungen, Magic Link, OAuth (Google/Microsoft)       | **stable**       |                                                                    |
| Berechtigungen & Gruppen (Capability + Resource-ACL)        | **stable**       | Zweistufige Autorisierung ist der gehärtete Kern des Projekts.     |
| Kommentare, Revisionen/Diff, Pflichtlektüre                 | **stable**       | Revision-Diff-UX wird noch poliert.                                |
| Backup / Restore, Datenexport (Markdown), Kontolöschung     | **stable**       | Datenportabilität + Löschung.                                      |
| REST-API `/api/v1`, API-Keys                                | **stable**       | Versionierter Vertrag.                                             |
| Audit-Log (+ SIEM-Export)                                   | **stable**       |                                                                    |
| Webhooks (ausgehend)                                        | **stable**       |                                                                    |
| MFA (TOTP, Passkeys, team-erzwungen), SSO (SAML/OIDC), SCIM | **beta**         | Funktioniert; gegen Ihren IdP validieren.                          |
| Echtzeit-Kollaboration (Yjs)                                | **beta**         |                                                                    |
| KI: BYO-LLM-Chat / Smart Actions, Bildgenerierung           | **beta**         | Betreiber-konfigurierter Provider; siehe [PRIVACY.md](PRIVACY.md). |
| MCP-Endpunkt (KI-Tools über die API)                        | **beta**         | OAuth- + API-Key-Auth; dieselbe zweistufige Autorisierung.         |
| Ordner-Freigabe + Pull-API (Quelle für statische Sites)     | **beta**         |                                                                    |
| „Senden an"-Push-Endpunkte (Webhook / n8n)                  | **beta**         |                                                                    |
| Git-Mirror-Ordnerverbindungen                               | **beta**         |                                                                    |
| Gamification, Speicherkontingente, Web Push                 | **beta**         |                                                                    |
| Obsidian-Plugin (Push + inkrementeller Pull)                | **beta**         | Noch nicht im Obsidian-Community-Registry.                         |
| WordPress-Plugin (Browse-Import)                            | **beta**         | v0.2.0, Installation aus dem Quellcode.                            |
| n8n-Community-Node                                          | **experimental** | Noch nicht im n8n-Registry.                                        |
| Kirby-Plugin (Browse-Import)                                | **preview**      | v0.1.0; Panel-UI noch nicht zur Laufzeit verifiziert.              |

## Kurzfristig (Beta)

- Stabilitäts-/QA-Durchgang über die Integrationen WordPress / Kirby / Starlight.
- KI-Offenlegung + „experimental/beta"-Labels **in der UI** sichtbar gemacht
  (derzeit hier + in [KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md) dokumentiert).
- Politur der Revision-Diff-UX.

## Später (nach der Beta)

- Inkrementeller (`updatedSince`) Pull für die CMS-Plugins;
  Origin-Beschränkung für Bild-Sideload; reichhaltigere Mapping-UIs.
- Veröffentlichung in die npm-/Obsidian-/n8n-Registries, sobald jede Integration
  validiert ist.

## Wie Breaking Changes zu lesen sind

Breaking Changes an **stable**-Oberflächen erhalten einen Deprecation-Hinweis +
Migrationspfad und eine SemVer-MAJOR-Erhöhung. **beta/experimental/preview**-
Oberflächen können sich innerhalb eines MINOR-Release ändern — pinnen Sie eine
Version, wenn Sie von ihnen abhängen. Siehe `CHANGELOG.md`.
