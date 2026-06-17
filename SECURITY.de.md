> 🇩🇪 Deutsch · [🇬🇧 English](SECURITY.md)

> _Maßgeblich ist die englische Fassung; diese Übersetzung kann ihr hinterherhinken._

# Sicherheitsrichtlinie

Wir nehmen die Sicherheit von Orimora und der Daten, die unsere Nutzer ihm
anvertrauen, ernst. Dieses Dokument erklärt, wie man eine Schwachstelle meldet und
was Sie im Gegenzug von uns erwarten können.

## Unterstützte Versionen

Orimora befindet sich in der **Closed Beta**. Sicherheitsfixes werden nur für das
**neueste Release auf `main`** (neuester Tag) bereitgestellt; ältere Tags werden
während der Beta nicht zurückportiert. Betreiben Sie eine aktuelle Version und
beobachten Sie die Releases auf Sicherheitsupdates. Dependency-Advisories werden in
CI gegated (`yarn audit` + die Lizenz-/Allow-List-Prüfung) und wöchentlich nach
einem Zeitplan durchgekämmt.

| Version                        | Unterstützt                        |
| ------------------------------ | ---------------------------------- |
| Neuester `main` / neuester Tag | ✅                                 |
| Ältere Tags                    | ❌ — auf die neueste aktualisieren |

## Eine Schwachstelle melden

Bitte melden Sie Sicherheitsprobleme vertraulich an **security@orimora.com**.

Eröffnen Sie für Sicherheitsprobleme **kein** öffentliches GitHub-Issue.

Fügen Sie so viel wie möglich von Folgendem bei:

- Eine Beschreibung des Problems und seiner Auswirkungen.
- Schritte zur Reproduktion (Proof-of-Concept, betroffene URL/Endpunkt,
  Request-Beispiele).
- Die betroffene Version / der betroffene Commit sowie Ihr Deployment-Typ
  (selbst gehostet vs. gehostet).
- Alle Logs oder Screenshots, die uns bei der Reproduktion helfen.

Wenn Sie Ihren Bericht verschlüsseln möchten, fordern Sie unseren PGP-Schlüssel in
einer ersten (unverschlüsselten) Nachricht an, und wir stellen ihn bereit.

## Unsere Zusage (SLA)

| Phase                     | Ziel                                               |
| ------------------------- | -------------------------------------------------- |
| Eingangsbestätigung       | innerhalb von **2 Werktagen**                      |
| Triage & Schweregrad      | innerhalb von **5 Werktagen**                      |
| Fix- oder Mitigationsplan | nach der Triage kommuniziert, nach Schweregrad     |
| Öffentliche Offenlegung   | nach Auslieferung eines Fixes mit Ihnen abgestimmt |

Wir halten Sie durchgehend auf dem Laufenden, nennen Sie auf Wunsch in den
Release-Notes und stimmen einen Offenlegungszeitplan mit Ihnen ab.

## Safe Harbor

Wir werden keine rechtlichen Schritte gegen Forscher verfolgen oder unterstützen, die:

- Sich in gutem Glauben bemühen, diese Richtlinie einzuhalten.
- Datenschutzverletzungen, Datenzerstörung und Beeinträchtigung des Dienstes vermeiden.
- Nur mit Konten interagieren, die ihnen gehören oder für deren Test sie eine
  ausdrückliche Erlaubnis haben.
- Daten **nicht** über das zur Demonstration der Schwachstelle erforderliche
  Minimum hinaus exfiltrieren, aufbewahren oder weitergeben, und solche Daten nach
  der Meldung löschen.
- Uns eine angemessene Zeit zur Behebung geben, bevor eine öffentliche Offenlegung
  erfolgt.

Aktivität, die im Einklang mit dieser Richtlinie durchgeführt wird, gilt als
autorisiert, und wir werden mit Ihnen zusammenarbeiten, um das Problem schnell zu
verstehen und zu lösen.

## Geltungsbereich

Im Geltungsbereich:

- Die Orimora-Anwendung (dieses Repository) und ihre API.
- Fehler in Authentifizierung, Autorisierung und Mandanten-Isolation.
- Probleme mit Injection, SSRF, RCE und Datenexposition.

Außerhalb des Geltungsbereichs:

- Findings, die physischen Zugriff auf das Gerät eines Nutzers erfordern.
- Social Engineering von Orimora-Mitarbeitern oder -Nutzern.
- Denial-of-Service- / volumetrische Angriffe.
- Schwachstellen in Drittanbieter-Abhängigkeiten ohne nachgewiesene Auswirkung auf
  Orimora (bitte melden Sie diese upstream und lassen Sie es uns wissen).
- Meldungen von automatisierten Scannern ohne funktionierenden Proof-of-Concept.

Danke, dass Sie dazu beitragen, Orimora und seine Nutzer sicher zu halten.
