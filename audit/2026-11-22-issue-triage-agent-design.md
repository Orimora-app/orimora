# Issue-Prozess mit Agenten: Design und Bedrohungsmodell

Stand: 2026-11-22. Status: **Stufen 0 und 1 umgesetzt, Stufe 2 gebaut und abgeschaltet, Stufe 3
nicht gebaut.** Stufe 2 wird durch zwei Handgriffe des Maintainers aktiv (siehe „Freischalten“).

## Ziel

Ab der Open Beta kommen Meldungen von außen. Ein Maintainer soll dabei

- nichts verlieren (jede Meldung hat einen Zustand),
- informiert bleiben, ohne den Tracker täglich zu lesen,
- Routinearbeit an Agenten abgeben können, ohne dass fremder Text Schaden anrichtet.

GitHub Issues sind der einzige Eingang. Das Formular auf der Website und der private Tracker
dahinter sind entfernt (`orimora-homepage`, Commit `480f939`).

## Ablauf

| Zustand               | Label              | Wer setzt ihn                                |
| --------------------- | ------------------ | -------------------------------------------- |
| Eingegangen           | `needs-triage`     | Vorlage, sonst `issue-intake.yml`            |
| Rückfrage offen       | `needs-info`       | Triage-Agent oder Maintainer                 |
| Angenommen            | `accepted`         | **nur der Maintainer**                       |
| Wartet auf anderes    | `blocked`          | Maintainer                                   |
| Dringlichkeit         | `P1`, `P2`, `P3`   | `P1` nur der Maintainer, `P2`/`P3` Vorschlag |
| Bereich               | `area: …`          | Triage-Agent oder Maintainer                 |
| Strukturelle Schwäche | `tech-debt`        | beide                                        |
| Erledigt              | geschlossen per PR | `Fixes #n` im PR gegen `dev`                 |

`accepted` ist die Schwelle: Vorher wird kein Code geschrieben. Technische Schulden laufen ab
jetzt als Issues mit `tech-debt`; `audit/TECH-DEBT.md` bleibt als Archiv der Einträge TD-1 bis
TD-7 stehen und bekommt keine neuen.

## Stufen

- **Stufe 0, Regeln im Tracker (umgesetzt).** Labels, Vorlagen mit `needs-triage`, Discussions
  für Fragen.
- **Stufe 1, deterministisch, ohne Agent und ohne Secret (umgesetzt).**
    - `issue-intake.yml`: jedes neue Issue bekommt `needs-triage`; `P1` weist den Maintainer zu
      (das erzeugt die Benachrichtigung).
    - `weekly-status.yml`: montags ein Issue „Status JJJJ-Www“ mit allem, was wartet, dem
      Maintainer zugewiesen. Das vorige wird geschlossen. Reines `gh`, kein Modell.
- **Stufe 2, Triage-Agent (gebaut, abgeschaltet).** `issue-triage.yml` liest ein neues Issue,
  schlägt Typ, Bereich und Priorität vor, nennt mögliche Duplikate, fragt fehlende Angaben nach
  und ordnet die Meldung im Code ein. Er entscheidet nichts.
- **Stufe 3, Umsetzung durch einen Agenten (nicht gebaut).** Angenommene Issues werden in einer
  Claude-Code-Sitzung des Maintainers abgearbeitet: Branch, PR gegen `dev` mit `Fixes #n`, CI,
  Merge durch den Maintainer. Das ist der heutige Arbeitsweg und braucht keine neue Infrastruktur.
  Eine Automatik per Label wäre ein eigenes Design (siehe „Nicht Teil“).

## Bedrohungsmodell für Stufe 2

Der Text eines Issues stammt von Unbekannten und landet im Kontext eines Agenten, der im
Repository läuft. Die Annahme ist: **Der Agent lässt sich überreden.** Die Grenze liegt deshalb
nicht im Prompt, sondern in dem, was der Job kann.

| Nr. | Bedrohung                                                    | Gegenmaßnahme                                                                                                                                                                                              |
| --- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | Issue-Text weist den Agenten an, Code zu ändern oder pushen  | Job hat `contents: read`. Checkout mit `persist-credentials: false`. Kein Schreibwerkzeug außer T3.                                                                                                        |
| T2  | Abfluss von Secrets                                          | Der Job kennt nur den Modell-Schlüssel und das `GITHUB_TOKEN` mit `issues: write`. Kein Deploy-, Registry- oder Signier-Secret. `WebFetch`/`WebSearch` gesperrt, kein freies `Bash`.                       |
| T3  | Agent setzt `accepted`/`P1`, schließt, ändert fremde Issues  | Einziger Schreibweg ist `.github/scripts/triage-apply.sh`: Label-Allowlist ohne Entscheidungs-Labels, Issue-Nummer aus dem Event statt aus einem Argument, kein Schließen, kein Bearbeiten von Titel/Text. |
| T4  | Spam oder Beleidigung im Namen des Projekts                  | Ein Kommentar je Issue (Marker), höchstens 6000 Byte, Erwähnungen werden entschärft. Restrisiko: ein unpassender Kommentar; er ist löschbar und als Agenten-Kommentar gekennzeichnet.                      |
| T5  | Ausführen von Code aus dem Issue oder aus einem fremden Fork | Der Job läuft nur auf `issues: opened`, also immer auf dem Stand des Standard-Branches. Kein Build, kein Test, kein Installieren. Reproduktion gehört nicht zur Triage.                                    |
| T6  | Agent folgt Links aus dem Issue                              | Kein Netzwerkwerkzeug; `gh` nur für `issue view`, `issue list`, `search issues`.                                                                                                                           |
| T7  | Sicherheitslücke wird öffentlich ausgebreitet                | Anweisung: keine Analyse, Verweis auf `security@orimora.com`. Das ist eine Prompt-Regel und damit weich; hart ist nur, dass der Agent nichts Privates kennt, was er ergänzen könnte.                       |
| T8  | Kosten durch Massen-Issues                                   | `timeout-minutes: 10`, `--max-turns 25`, ein Lauf je Issue. Restrisiko bleibt; Gegenmittel ist der Schalter `TRIAGE_AGENT_ENABLED`.                                                                        |
| T9  | Der Agent irrt sich (falsches Duplikat, falsche Einordnung)  | Er vergibt nur Vorschläge. `duplicate` schließt nichts. Der Wochenbericht zeigt alles, was auf eine Entscheidung wartet.                                                                                   |

Die Action selbst nennt den Betrieb für Nutzer ohne Schreibrecht (`allowed_non_write_users`)
ausdrücklich riskant und empfiehlt ihn nur mit minimalen Rechten und eingeschränkten Werkzeugen.
Genau das ist die Konfiguration hier.

## Was nicht geprüft ist

- Die Action lief in diesem Repository noch nie. Die Schreibweise der Werkzeug-Muster in
  `claude_args` (`Write(/tmp/triage-comment.md)`, `Bash(./.github/scripts/triage-apply.sh:*)`)
  folgt der Dokumentation, ist aber ungetestet. Der erste Lauf gehört auf ein selbst angelegtes
  Test-Issue.
- `triage-apply.sh` ist lokal gegen ein nachgestelltes `gh` geprüft (Allowlist, abgelehnte
  Labels, nicht-numerische Issue-Nummer, zweiter Kommentar, Größenlimit), nicht gegen GitHub.
- Workflows auf `issues` laufen vom Standard-Branch. Alles hier wirkt erst nach dem Merge
  `dev` → `main`.

## Freischalten von Stufe 2

1. Secret `ANTHROPIC_API_KEY` im Repository anlegen (eigener Schlüssel mit Ausgabenlimit).
2. Variable `TRIAGE_AGENT_ENABLED` auf `true` setzen.
3. Ein Test-Issue anlegen, Lauf und Kommentar ansehen, Test-Issue schließen.

Abschalten: Variable zurück auf `false`.

## Nicht Teil

- **Automatische Umsetzung per Label.** Ein Agent mit `contents: write`, der fremden Issue-Text
  liest, ist eine andere Risikoklasse (T1 entfällt als Schutz). Wenn gewünscht: eigenes Design,
  mindestens mit PR-Pflicht, geschütztem `.github/` und Lauf nur nach Label durch den Maintainer.
- **Automatisches Schließen** alter `needs-info`-Issues. Der Wochenbericht listet sie; schließen
  bleibt eine Entscheidung.
- **Triage von Pull Requests.** Fremder Code statt fremdem Text; eigenes Thema.
