# Notfall-Anmeldelink per Kommandozeile: Design und Bedrohungsmodell

Stand: 2026-11-20. Status: **freigegeben und umgesetzt** (2026-11-20, alle drei Entscheidungen wie vorgeschlagen).

## Problem

Die Anmeldung läuft über einen Link per E-Mail (dazu Passkey und SSO). Daraus folgen zwei
Sackgassen:

1. **Erster Start ohne funktionierenden Mailserver.** Der Betreiber kann das erste Konto nicht
   anlegen. Ein Passkey setzt ein Konto voraus, SSO muss eigens eingerichtet sein.
2. **Spätere Aussperrung.** Fällt der Mailserver aus oder ändert sich das Postfach, kommt ein
   Admin ohne Passkey nicht mehr hinein, auch nicht, um die Mail-Einstellungen zu prüfen.

Seit Commit `546086e` sagt die App das ehrlich (Start-Log, Login-Seite, Doku). Einen Weg hinein
gibt es damit aber noch nicht.

## Lösung in einem Satz

Ein Skript im Container erzeugt für eine Adresse einen einmaligen Anmeldelink und gibt ihn im
Terminal aus. Es ersetzt nur den Transportweg „E-Mail“; die Prüfung des Links bleibt die
vorhandene.

```
docker exec -it <container> node scripts/login-link.mjs admin@firma.de
```

Ausgabe: `https://<APP_URL>/verify?token=…`, gültig 15 Minuten, einmal verwendbar.

## Wie es funktioniert

- **Eigenständiges Skript** `scripts/login-link.mjs`, reines Node mit dem `postgres`-Treiber, nach
  dem Muster von `run-migrations.mjs`. Es wird wie dieses ins Image kopiert. Es liest
  `DATABASE_URL`, `MAGIC_LINK_SECRET` und `APP_URL` aus der Umgebung des Containers.
- **Gleicher Token wie beim Magic Link.** 32 Zufallsbytes, in `magic_link_tokens` nur als
  HMAC-SHA256 mit `MAGIC_LINK_SECRET` gespeichert (wie `hashToken` in `auth/magic-link.ts`).
  Abweichend läuft er nach 15 Minuten ab statt nach einer Stunde.
- **Einlösen über das vorhandene `/verify`.** Damit gelten unverändert: atomares Einlösen
  (einmalig), Ratenbegrenzung, Zwei-Faktor-Abfrage, Ersetzen aller anderen Sitzungen des Kontos,
  die Regel für neue Konten in `findOrCreateUser`.
- **Kein neuer Netzwerk-Endpunkt.** Bewusst kein interner HTTP-Aufruf mit Geheimnis: Ein
  Endpunkt, der Anmeldelinks ausstellt, wäre über den Reverse Proxy erreichbar und bei einem
  durchgesickerten Geheimnis eine Kontoübernahme für jedes Konto.

## Regeln im Skript

| Fall                                              | Verhalten                                              |
| ------------------------------------------------- | ------------------------------------------------------ |
| Adresse gehört zu einem aktiven Konto             | Link ausstellen                                        |
| Adresse unbekannt, **kein** Konto auf der Instanz | Link ausstellen (erstes Konto, wie beim Magic Link)    |
| Adresse unbekannt, es gibt bereits Konten         | Ablehnen. Kein Umgehen der geschlossenen Registrierung |
| Konto gesperrt                                    | Ablehnen                                               |
| `MAGIC_LINK_SECRET` oder `APP_URL` fehlt          | Abbrechen mit klarer Meldung, nichts schreiben         |

Der Link erscheint nur auf der Standardausgabe. Das Skript schreibt ihn in kein Log und nimmt
ihn nicht als Argument entgegen. Die Adresse steht als Argument in der Shell-Historie; das ist
kein Geheimnis.

## Nachvollziehbarkeit

Die Spur entsteht beim **Einlösen**, nicht beim Ausstellen. Das Skript markiert den Token mit
`issued_by = 'operator'` (neue, optionale Spalte, Migration 0102) und schreibt sonst nichts.
Wird der Link eingelöst, erledigt die App den Rest über ihre normalen Services:

- **Audit-Eintrag** `auth.operator_link_used` (Stufe „warning“) für das betroffene Konto.
- **Hinweis auf der Startseite** des betroffenen Kontos, bis es ihn schließt: „Du wurdest mit
  einem Link vom Server angemeldet.“ So bemerkt ein Nutzer eine Anmeldung in seinem Namen.

Abweichung vom ersten Entwurf: Dort schrieb das Skript den Audit-Eintrag selbst. Verworfen, weil
das Skript dann das Audit-Schema kennen müsste und ein nie benutzter Link keine Wirkung hat. Der
Hinweis ist ein Banner statt einer Benachrichtigung, weil sich Benachrichtigungstypen stumm
schalten lassen. Beim allerersten Konto gibt es noch kein Team, dort entfällt beides.

## Bedrohungsmodell

| Nr. | Bedrohung                                                  | Bewertung und Gegenmaßnahme                                                                                                                                                                                 |
| --- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Angreifer mit Shell im Container stellt sich Links aus     | Kein neuer Schaden: Wer dort eine Shell hat, liest ohnehin Datenbank und Geheimnisse und kann Sitzungen direkt anlegen. Das Skript senkt nur den Aufwand.                                                   |
| T2  | Link sickert durch (Terminal-Verlauf, Bildschirmfreigabe)  | 15 Minuten gültig, einmal verwendbar, nicht im Log. Restrisiko bleibt innerhalb des Zeitfensters.                                                                                                           |
| T3  | Betreiber meldet sich als fremder Nutzer an                | Technisch schon heute über die Datenbank möglich. Neu sind Audit-Eintrag und Hinweis an den Nutzer. Ein böswilliger Betreiber kann den Audit-Eintrag löschen; das ist bei Selbsthosting nicht verhinderbar. |
| T4  | Umgehen der geschlossenen Registrierung                    | Unbekannte Adressen werden abgelehnt, sobald ein Konto existiert. Zusätzlich greift `findOrCreateUser` beim Einlösen.                                                                                       |
| T5  | Umgehen der Zwei-Faktor-Anmeldung                          | Nicht möglich, `/verify` verlangt den zweiten Faktor wie bei jedem Magic Link.                                                                                                                              |
| T6  | Skript und App laufen auseinander (Schema, Hash-Verfahren) | Test, der mit den Funktionen des Skripts einen Token gegen die Test-Datenbank ausstellt und ihn mit dem echten `verifyMagicLink` einlöst. Bricht bei jeder Abweichung.                                      |
| T7  | Mehrfaches Einlösen, gleichzeitige Anfragen                | Vorhandenes atomares Einlösen in `verifyMagicLink`.                                                                                                                                                         |
| T8  | Link zeigt auf falschen Host                               | Der Link wird aus `APP_URL` gebaut, nicht aus einer Eingabe.                                                                                                                                                |

## Nicht Teil dieses Vorhabens

- **Verlorener zweiter Faktor.** Der Link umgeht ihn bewusst nicht. Eine Wiederherstellung dafür
  wäre ein eigenes Design.
- **Automatischer Link im Server-Log** beim ersten Start. Verworfen: legt ungefragt ein
  Anmeldegeheimnis in Logs, die oft weitergeleitet und lange aufbewahrt werden, und hilft nicht
  bei falsch eingetragenem Mailserver.
- **Admin oder Start-Token per Umgebungsvariable.** Verworfen: ein dauerhaftes Geheimnis, das
  verwaltet und wieder entfernt werden muss.

## Begleitend, ohne Sicherheitsrelevanz

Nach einer Anmeldung per Link ohne hinterlegten Passkey einmalig auf den Passkey hinweisen, damit
das Konto nicht dauerhaft an der Mail hängt. Der Schritt steht schon in der Einrichtungsliste;
gemeint ist ein deutlicherer Hinweis direkt nach dem Login.

## Umfang der Umsetzung

- `scripts/login-link.mjs` mit exportierten, testbaren Funktionen, Aufnahme ins `Dockerfile`.
- Audit-Aktion, Hinweis in der App samt Texten in EN und DE.
- Tests: Regeln der Tabelle oben, Einlösen über `verifyMagicLink` (T6), Ablauf nach 15 Minuten.
- Doku: Abschnitt „Ausgesperrt?“ in den Guides zu E-Mail-Problemen und Deployment, EN und DE.

## Entscheidungen zur Freigabe

1. **Für wen?** Vorschlag: jedes aktive Konto, nicht nur Admins. Wer die Shell hat, kann ohnehin
   alles; eine Beschränkung auf Admins brächte keine Sicherheit, würde aber die Hilfe für
   ausgesperrte Nutzer verhindern.
2. **Gültigkeit 15 Minuten?** Kürzer als der Magic Link (60 Minuten), weil der Link sofort
   benutzt wird.
3. **Hinweis in der App an den Nutzer?** Vorschlag: ja.
