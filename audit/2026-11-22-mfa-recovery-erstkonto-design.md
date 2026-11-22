# Verlorener zweiter Faktor und erstes Konto: Design und Bedrohungsmodell

Stand: 2026-11-22. Status: **freigegeben und umgesetzt** (2026-11-22, Entscheidungen 1 bis 4 wie
empfohlen, Entscheidung 5: kein Assistent im Browser). Abweichungen stehen am Ende.
Bezug: Issue #56, `audit/2026-11-20-notfall-anmeldelink-design.md`.

## Befund

Die Ausgangsannahme „es gibt keinen Wiederherstellungsweg“ stimmt nur zum Teil. Geprüft am Code:

| Baustein                            | Stand                                                                                                                      |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Backup-Codes                        | Vorhanden: 10 Stück bei der TOTP-Einrichtung (`services/mfa.ts`). Aber nur **32 Bit** je Code (`randomBytes(4)`).          |
| Reset durch einen Admin             | Endpunkt `POST /api/users.resetMfa` vorhanden, **ohne Oberfläche**. Die Doku verspricht ihn trotzdem (`guides/security`).  |
| Reset für den einzigen Admin        | **Fehlt.** `scripts/login-link.mjs` umgeht den zweiten Faktor bewusst nicht. Wer TOTP und Codes verliert, ist ausgesperrt. |
| Benachrichtigung des Betroffenen    | Fehlt beim Admin-Reset. Ein Login mit Backup-Code erzeugt keinen Audit-Eintrag.                                            |
| Schutz des Eigentümers              | Fehlt: jeder Admin kann den Faktor des Eigentümers entfernen.                                                              |
| Erstes Konto                        | Kein Assistent. Ohne SMTP zeigt `/login` eine Sackgasse, die das CLI-Skript nicht nennt.                                   |
| Wettlauf um das erste Konto         | Besteht heute: Mit funktionierendem SMTP wird Eigentümer, wer zuerst seine Adresse einträgt (`findOrCreateUser`).          |
| Registrierung nach dem ersten Konto | Widersprüchlich: Code-Default und `.env.example` `true` (offen), `docker-compose.yaml` und Doku `false`.                   |

Der letzte Punkt ist der schwerste: Wer `.env.example` unverändert übernimmt, betreibt eine
Instanz, auf der sich jeder mit einer beliebigen Adresse ein Konto anlegen kann.

## Marktvergleich in einem Absatz

Bei selbst gehosteten Produkten ist die Wiederherstellung dreistufig: Codes für den Nutzer, Reset
durch einen Admin, Reset per Kommandozeile im Container (Nextcloud `occ twofactorauth:disable`,
GitLab Rails-Konsole, Forgejo `admin user reset-mfa`, n8n `mfa:disable`). Beim ersten Konto ist
das häufigste Muster der ungeschützte Assistent („erster Besucher wird Admin“: Immich, Docmost,
n8n, Nextcloud). Es ist bequem und das schwächste; Coolify warnt selbst davor und begrenzt es auf
ein Zeitfenster. Die sicheren Varianten binden das erste Konto an Shell-Zugriff oder eine vorab
festgelegte Identität (Zulip: Link im Terminal, GitLab: Datei im Container, Coolify und n8n:
Variable). NIST SP 800-63B verlangt für gespeicherte Recovery-Codes mindestens 64 Bit und bei
jeder Wiederherstellung eine Benachrichtigung; OWASP verlangt für das Ändern von Faktoren eine
erneute Authentisierung. Quellen stehen im Recherchebericht zu Issue #56.

## Vorschlag A: verlorener zweiter Faktor

**A1, vorhandene Kette vervollständigen.**

- Knopf „Zweiten Faktor zurücksetzen“ auf der Mitgliederseite, mit Step-up wie bei der
  E-Mail-Änderung durch den Admin.
- Der Admin braucht dafür **selbst einen zweiten Faktor**. Heute passiert ein Admin ohne Faktor
  den Step-up, solange das Team MFA nicht erzwingt.
- Der Eigentümer ist vor dem Reset durch andere Admins geschützt. Sein Weg ist A2.
- Der Betroffene bekommt eine E-Mail und einen Hinweis in der App; Audit-Eintrag bleibt.
- Backup-Codes mit 80 Bit (statt 32). Bestehende Codes bleiben gültig, bis der Nutzer neue erzeugt.
- Login mit Backup-Code schreibt einen Audit-Eintrag; bei zwei oder weniger Restcodes ein Hinweis.

**A2, Reset per Kommandozeile als letzte Instanz.**

```
docker exec -it <container> node scripts/reset-mfa.mjs admin@firma.de
```

- Löscht TOTP und Backup-Codes des Kontos, Passkeys bleiben.
- Spur wie beim Notfall-Anmeldelink: Das Skript setzt eine Markierung, die App schreibt beim
  nächsten Login den Audit-Eintrag `mfa.operator_reset` und zeigt dem Konto einen Hinweis.
- Erzwingt das Team MFA, landet das Konto nach dem Login wie heute auf der Einrichtungsseite.
- Kein neuer Netzwerk-Endpunkt, kein Geheimnis in Logs.

**A3, Vorbeugung.** Nach der TOTP-Einrichtung auf einen Passkey als zweiten Weg hinweisen. Ein
Passkey meldet heute ohne TOTP an und ist damit faktisch schon ein Wiederherstellungsweg.

**Verworfen:** Reset per E-Mail-Link an den Nutzer selbst (der erste Faktor ist das Postfach, MFA
fiele auf einen Faktor zusammen) und ein Link, der den Faktor still umgeht.

## Vorschlag B: erstes Konto

**B1, Führung statt Sackgasse.** Solange kein Konto existiert, zeigt `/login` einen
Erststart-Hinweis mit dem exakten Befehl für den Anmeldelink. Nach dem ersten Login wird ein
Passkey angeboten. Die Guides zu Installation und Deployment nennen das Skript.

**B2, erstes Konto an eine vorab benannte Adresse binden.** Neue Variable `INITIAL_ADMIN_EMAIL`,
kein Geheimnis. Solange kein Konto existiert, bekommt nur diese Adresse einen Anmeldelink (per
E-Mail oder per Skript). Das schließt den Wettlauf, ohne ein Geheimnis in Umgebung oder Logs.

**B3, Registrierung standardmäßig geschlossen.** `ALLOW_REGISTRATION` bekommt überall den
Default `false`: Code, `.env.example`, Compose-Dateien, Doku. Beitritt läuft über Einladungen.

**Verworfen:** Assistent im Browser. Ungeschützt ist er ein Wettlauf um die Instanz. Mit
Setup-Code ist er dasselbe Tor wie das Skript plus ein neuer unauthentifizierter Endpunkt, und
ohne Passwort müsste er zwingend einen Passkey registrieren.

## Bedrohungsmodell

| Nr. | Bedrohung                                                     | Bewertung und Gegenmaßnahme                                                                                                                                        |
| --- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T1  | Admin übernimmt ein Konto (E-Mail ändern, Faktor entfernen)   | Besteht heute über den Endpunkt. Neu: eigener Faktor Pflicht, Step-up, Benachrichtigung des Betroffenen, Audit. Der Eigentümer ist ausgenommen.                    |
| T2  | Angreifer mit gestohlener Admin-Sitzung setzt Faktoren zurück | Step-up verlangt den Faktor des Admins, die Sitzung allein reicht nicht.                                                                                           |
| T3  | Shell-Zugriff im Container setzt Faktoren zurück              | Kein neuer Schaden: Wer dort eine Shell hat, kann die Zeilen direkt löschen. Neu ist die Spur beim nächsten Login.                                                 |
| T4  | Erraten eines Backup-Codes                                    | Heute 32 Bit bei 5 Versuchen je Minute. Neu 80 Bit. Die Ratenbegrenzung bleibt.                                                                                    |
| T5  | Fremder legt das erste Konto an (Wettlauf)                    | Mit B2 nur noch für die benannte Adresse möglich. Ohne die Variable gibt es das erste Konto nur per Skript.                                                        |
| T6  | Fremde legen später Konten an                                 | Mit B3 geschlossen, solange der Betreiber die Registrierung nicht bewusst öffnet.                                                                                  |
| T7  | Tippfehler in `INITIAL_ADMIN_EMAIL` sperrt den Betreiber aus  | Variable korrigieren und neu starten, oder Skript mit der richtigen Adresse. Das Skript prüft dieselbe Regel und nennt die erwartete Adresse nicht in der Ausgabe. |
| T8  | Skript und App laufen auseinander                             | Test gegen das echte Schema, wie beim Anmeldelink.                                                                                                                 |

Nicht Teil: TOTP-Abfrage bei Passkey-, SSO- und Social-Login. Das ist laut MFA-Design Absicht,
aber der schwächste Pfad bei Google- und Microsoft-Login und ein eigenes Thema.

## Was sich für bestehende Installationen ändert

- **B3 ist eine Verhaltensänderung:** Wer `ALLOW_REGISTRATION` nicht gesetzt hat und auf den
  Code-Default `true` baut, hat nach dem Update eine geschlossene Registrierung. Bestehende
  Konten sind nicht betroffen. Das gehört in die Release-Notizen.
- **B2 mit Sperre ohne Variable** ändert den ersten Start für alle, die heute nur SMTP eintragen:
  Sie müssen zusätzlich `INITIAL_ADMIN_EMAIL` setzen oder das Skript nutzen.
- A1 und A2 ändern nichts an bestehenden Konten.

## Umfang

- Migration: Markierung für den Reset per Skript (analog `issued_by` beim Anmeldelink).
- `scripts/reset-mfa.mjs` mit Tests, Aufnahme ins `Dockerfile`.
- Mitgliederseite, Audit-Aktionen, Benachrichtigung, Texte in EN und DE.
- `findOrCreateUser`, `login-link.mjs` und Login-Seite für B1 und B2.
- Defaults und Doku für B3; Guides zu Sicherheit, Installation, Deployment, Konfiguration.

Geschätzter Aufwand: 4 bis 5 Stunden Agent-Zeit, dazu CI und ein Review-Durchgang.

## Entscheidungen zur Freigabe

1. **A1 und A2 zusammen umsetzen, A3 als Hinweis?** Empfehlung: ja.
2. **Eigentümer vor Reset durch andere Admins schützen?** Empfehlung: ja. Folge: Der Eigentümer
   braucht bei Verlust den Weg über die Kommandozeile.
3. **B2: Was gilt ohne `INITIAL_ADMIN_EMAIL`?** Empfehlung: erstes Konto nur per Skript, kein
   Anmeldelink per E-Mail an beliebige Adressen. Alternative: Verhalten wie heute mit Warnung im
   Start-Log.
4. **B3: Registrierung standardmäßig geschlossen?** Empfehlung: ja, vor der Open Beta.
5. **Kein Assistent im Browser?** Empfehlung: kein Assistent, stattdessen B1 und B2.

## Umsetzung: Abweichungen und Präzisierungen

- **Spur des Resets per Skript.** Die App schreibt den Audit-Eintrag `mfa.operator_reset` und
  setzt den Hinweis beim ersten Request des Kontos nach dem Reset (Session-Hook), nicht erst
  beim nächsten Login. So erfährt auch ein Konto mit noch offener Sitzung sofort davon. Die
  Markierung ist die Spalte `users.mfa_operator_reset_at` (Migration 0103). Für ein Konto ohne
  Team (erstes Konto vor dem Onboarding) gibt es kein Audit-Log; dort wird nur die Markierung
  gelöscht.
- **Kein Orakel im Login-Formular.** Ist `INITIAL_ADMIN_EMAIL` gesetzt, antwortet das Formular
  auf jede Adresse gleich („Link verschickt“). Sonst ließe sich die hinterlegte Adresse durch
  Probieren bestätigen. Ohne die Variable sagt das Formular offen, dass kein Link verschickt
  wurde; das ist eine Eigenschaft der Instanz, nicht einer Adresse.
- **Erstkonto-Regel an jeder Einfügestelle.** Die Regel liegt in `auth/account-creation.ts` und
  gilt auch für angenommene Einladungen und SCIM. Beide setzen ein Team voraus und können auf
  einer wirklich leeren Instanz nicht vorkommen (Konten werden nie hart gelöscht); die Prüfung
  ist dort Vorsorge. Ein Test schlägt fehl, sobald eine neue Einfügestelle für Nutzer entsteht.
- **Backup-Code auch beim Step-up.** Der Audit-Eintrag `mfa.backup_code_used` entsteht nicht nur
  beim Login, sondern auch, wenn ein Backup-Code für eine erneute Bestätigung verbraucht wird.
- **Hinweise als Banner.** Die Hinweise an das Konto (Reset durch Admin, Reset per Skript,
  wenige Backup-Codes) sind schließbare Banner auf der Startseite, wie beim Notfall-Anmeldelink,
  weil sich Benachrichtigungstypen stumm schalten lassen. Beim Reset durch einen Admin kommt
  die E-Mail hinzu.
- **SSO und geschlossene Registrierung.** Ein Konto, das beim ersten Login über Google,
  Microsoft, OIDC oder SAML entstünde, zählt als Registrierung. Das war schon vorher so, wird
  mit dem neuen Default aber für mehr Installationen sichtbar und steht jetzt in der Doku.
