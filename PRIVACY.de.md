> 🇩🇪 Deutsch · [🇬🇧 English](PRIVACY.md)

> _Maßgeblich ist die englische Fassung; diese Übersetzung kann ihr hinterherhinken._

# Datenschutz & Datenflüsse (für Betreiber)

Orimora ist **selbst gehostete Software**. Wenn Sie sie betreiben, **sind Sie der
Verantwortliche** im Sinne der DSGVO für die personenbezogenen Daten, die sie
verarbeitet; Orimora (das Projekt) erhält niemals Ihre Daten. Dieses Dokument
erklärt in klaren Worten, was die Software speichert, was Ihren Server verlässt
und was sie niemals tut — damit Sie Ihre eigene Datenschutzerklärung verfassen und
Ihren Nutzern ehrlich Auskunft geben können.

> Dies ist eine technisch ehrliche Beschreibung des Verhaltens der Software, keine
> rechtliche Datenschutzerklärung. Die In-App-Datenschutzseite (`/privacy`) sowie
> die [AVV-Vorlage](docs/src/content/docs/guides/) + der Leitfaden zu
> Unterauftragsverarbeitern sind die für Endnutzer/Betreiber gedachten rechtlichen
> Dokumente.

## Was Orimora speichert (auf **Ihrer** Infrastruktur)

All dies liegt in dem PostgreSQL-, Redis- und Datei-/S3-Speicher, den **Sie**
bereitstellen — niemals irgendwo sonst:

- **Konten:** E-Mail, Anzeigename, Locale; Passwörter/Tokens werden **gehasht**
  gespeichert (niemals im Klartext), Secrets verschlüsselt at rest (AES-256-GCM).
- **Inhalte:** Dokumente, Sammlungen, Tags, Kommentare, Anhänge, Revisionen.
- **Betrieblich:** Sitzungen, API-Keys (gehasht), Audit-Log,
  Benachrichtigungseinstellungen, Zustand von Hintergrund-Jobs.

## Was Ihren Server verlässt — und nur dann

Orimora führt **keine eigenen ausgehenden Netzwerkaufrufe** durch. Egress erfolgt
**nur** für Funktionen, die Sie konfigurieren und die Ihre Nutzer aufrufen:

| Egress                                                                              | Wann                                                                              | Wohin                                                                                                                                                                             |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **KI-Funktionen** (Chat, Smart Actions, Bildgenerierung, MCP-gestützte Bearbeitung) | nur wenn Sie einen LLM-/Bild-Provider konfigurieren **und** ein Nutzer KI aufruft | den **von Ihnen konfigurierten OpenAI-kompatiblen Endpunkt** (Ihr eigener / Ihr gewählter Provider). Der betreffende Dokumentinhalt bzw. Prompt wird an diesen Provider gesendet. |
| **E-Mail**                                                                          | Konto/Magic-Link, Einladungen, Benachrichtigungen                                 | den **von Ihnen konfigurierten SMTP-Server**                                                                                                                                      |
| **Ausgehende Veröffentlichung** (Webhooks, Git-Mirror, „Senden an")                 | betreiber-/nutzerkonfiguriert, beim Veröffentlichen/Senden                        | die **von Ihnen konfigurierten Endpunkte/Repositories**                                                                                                                           |
| **SSO / SCIM**                                                                      | falls Sie sie aktivieren                                                          | den **von Ihnen konfigurierten Identity-Provider**                                                                                                                                |
| **Fehler-Tracking** (optional, **standardmäßig deaktiviert**)                       | unerwartete 5xx-Fehler, nur wenn Sie `SENTRY_DSN` setzen                          | **Ihr** Sentry/GlitchTip. Payloads werden **bereinigt** (E-Mails/Tokens redigiert); routinemäßige 4xx werden niemals gesendet.                                                    |

Es gibt **keinen Volltextsuche-Egress** — die Suche ist lokale PostgreSQL-FTS. Es
gibt **keine Hintergrund-Indexierung / kein Embedding**, das Inhalte nach außen
versendet.

## Was Orimora niemals tut

- **Keine Telemetrie. Kein Phone-Home. Keine Analytics.** Orimora sendet **nichts**
  an das Orimora-Projekt oder einen Dritten unsererseits — es gibt kein
  Nutzungs-Tracking, kein Remote-Logging, keinen „Auf Updates prüfen"-Beacon.
  (Verifiziert: Die Codebasis enthält kein Analytics-SDK und kein Tracking-Skript.)
- **Keine Tracking-Cookies.** Nur funktionale Cookies: das Session-Cookie
  (HTTP-only, Secure, SameSite=Lax) und ein Locale-Cookie. Für diese ist kein
  Consent-Banner erforderlich.

## Logging

Strukturierte Logs **enthalten niemals PII oder Secrets** — keine Roh-E-Mails,
Tokens, Session-IDs, Provider-Keys oder Dokumentinhalte; nur IDs und Hashes
(Projektregel M-7). Die Aufbewahrung der Logs steuern Sie auf Ihrer eigenen
Infrastruktur.

## Aufbewahrung & Löschung

- **Soft Delete** (Papierkorb) ist wiederherstellbar, bis ein Cleanup-Job ihn
  endgültig entfernt; Audit-Log- und Outbound-Delivery-Logs haben konfigurierbare
  Aufbewahrung (`*_RETENTION_DAYS`).
- **Harte Löschung:** Konto-/Datenlöschung ist ein expliziter Pfad
  (`services/account-deletion.ts`), der personenbezogene Daten entfernt oder
  anonymisiert — nicht nur ein Soft Delete.

## Betroffenenrechte (Sie können DSARs erfüllen)

- **Export / Portabilität:** Export pro Nutzer sowie Sammlungs-/Team-Export in
  offenem **Markdown** (kein Lock-in). Audit-Log-Export für Compliance-Archive.
- **Löschung:** der oben genannte Konto-Löschpfad.
- **Auskunft/Berichtigung:** Nutzer bearbeiten ihr eigenes Profil/ihre eigenen
  Inhalte; Admins über die Team-Einstellungen + den Audit-Trail.

## Unterauftragsverarbeiter

Von Orimoras Seite: **keine** — es ist Software, die Sie betreiben. Der
LLM-/Bild-Provider, SMTP, das Fehler-Tracking und die Objektspeicher-Dienste, die
**Sie** wählen, sind **Ihre** Unterauftragsverarbeiter; führen Sie sie in Ihrer
eigenen Datenschutzerklärung auf. Siehe die Leitfäden **AVV-Vorlage** und
**Unterauftragsverarbeiter** in der Dokumentation, um loszulegen.

## KI-Offenlegung (wichtig)

Wenn Sie KI aktivieren: **Dokumentinhalte und Prompts werden an den von Ihnen
konfigurierten Modell-Provider gesendet.** Machen Sie dies Ihren Nutzern in Ihrer
eigenen Datenschutzerklärung klar und wählen Sie einen Provider, dessen Umgang mit
Daten Sie vertrauen (z. B. einen, der nicht auf Ihren Daten trainiert). Orimora
fügt keinen eigenen KI-Provider hinzu, vermittelt keinen und betreibt für keinen
einen Proxy.

---

_Fragen zum Datenverhalten der Software: eröffnen Sie eine Diskussion, oder sehen
Sie bei sicherheitsrelevanten Angelegenheiten in [SECURITY.md](SECURITY.md) nach._
