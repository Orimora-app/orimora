import type { TemplateDocument, WorkspaceTemplateContent } from './types';

const hub = (title: string, emoji: string, what: string, child: TemplateDocument) => ({
	title,
	emoji,
	markdown: `${what}\n\nJeder Eintrag ist ein **Unterdokument** dieser Seite. Lösche das Beispiel unten, sobald du einen echten Eintrag hast.`,
	children: [child],
});

const brainReadme = (
	withPara: boolean,
	withHandbook: boolean
) => `Das ist ein zweites Gehirn, sichtbar für alle in diesem Workspace. KI-Assistenten lesen und schreiben hier über den MCP-Server von Orimora. Die Regeln unten erlauben dem Assistenten, Dinge ohne Rückfrage richtig abzulegen.

## Aufbau

Sammlungen sind flach. Tiefe entsteht über Unterdokumente.

- Sammlung \`Inbox\`: schnelle Notizen. **Hier nie nach Antworten suchen.**
- Sammlung \`Journal\`: ein Dokument pro Tag, was passiert ist und was mir auffiel.
- Sammlung \`Brain\`: dieses README und die Hub-Dokumente. Neue Einträge sind **Unterdokumente** des passenden Hubs (\`parentDocumentId\`):
    - \`Entscheidungen\`: getroffene Entscheidungen mit Begründung. Hier suchen, wenn etwas geklärt ist.
    - \`Personen\`: ein Unterdokument pro Person, Titel \`<Vorname Nachname>\`.
${
	withPara
		? '    - `Lektüre`: Notizen zu Büchern und Artikeln, ein Unterdokument pro Quelle.\n- Sammlungen `Projekte`, `Bereiche`, `Ressourcen`: meine eigene Ablage, sortiert nach PARA. Ein Dokument pro Projekt in `Projekte`, die Notizen liegen darunter. Fertige Projekte archiviere ich selbst in der App. Nicht verschieben oder löschen.'
		: '    - `Projekte`: ein Unterdokument pro Projekt, die Notizen liegen darunter.\n    - `Lektüre`: Notizen zu Büchern und Artikeln, ein Unterdokument pro Quelle.'
}${withHandbook ? '\n- Sammlungen `Handbuch`, `Anleitungen`, `Entscheidungen`, `Meetings`: gemeinsames Teamwissen. Frei lesen, ändern nur auf meine Bitte. Eine Team-Entscheidung gehört in die Sammlung `Entscheidungen`, eine persönliche in den Hub `Entscheidungen` in `Brain`.' : ''}

## Tags (feste Liste, gesetzt mit \`assign_tags\`, keine neuen ohne Rückfrage)

- \`capture\`: rohe Inbox-Notiz, noch nicht verarbeitet
- \`decision\`: abgeschlossene Entscheidung mit Begründung
- \`followup\`: offene Aufgabe, die ich jemandem schulde, auch mir selbst
- \`question\`: offene Frage ohne Antwort
- \`insight\`: nicht offensichtliche Erkenntnis, die ich behalten will
- \`processed\`: Inbox- oder Journal-Eintrag, der verdichtet wurde

## Titel für neue Dokumente

| Art | Titelformat | Beispiel |
| --- | --- | --- |
| Meeting-Notiz | \`Meeting · JJJJ-MM-TT · <Thema>\` | \`Meeting · 2026-05-14 · Q3-Planung\` |
| Person | \`<Vorname Nachname>\` | \`Lena Schmidt\` |
| Entscheidung | \`Entscheidung · <kurze Frage>\` | \`Entscheidung · DB-Host wechseln?\` |
| Projekt | \`Projekt · <Name>\` | \`Projekt · Website-Relaunch\` |
| Lektüre-Notiz | \`<Autor>: <Titel>\` | \`K. Beck: Tidy First\` |

Lieber ein Titel als Hauptwort statt eines Satzes. Ich suche später nach Thema.

## So soll sich der Assistent verhalten

1. **Erst suchen.** Bevor du etwas beantwortest, zu dem ich Notizen haben könnte, nutze \`search_documents\` und sag, was du gefunden hast und was nicht.
2. **Ohne Rückfrage festhalten.** Ein kurzer Gedanke geht an \`quick_capture\`, Ereignisse von heute an \`journal_append\`, ein strukturierter Eintrag an \`create_document\` als Unterdokument des passenden Hubs.
3. **Anhängen statt überschreiben.** Nutze \`append_to_document\` oder eine Teiländerung. Ein ganzes Dokument ersetzt du nur, wenn ich darum bitte.
4. **Vor dem Löschen nachfragen.** Sag, was gelöscht wird und warum, bevor du \`delete_document\` aufrufst.
5. **In der Tag-Liste bleiben.** Passt etwas nicht, frag, bevor du einen Tag ergänzt.
6. **Für später schreiben.** Ich lese alles, was du schreibst. Kurz, sachlich, mit Quellen.

## Wöchentliches Verdichten (etwa 15 Minuten)

Gib dem Assistenten einmal pro Woche diesen Prompt:

> Lies das Inbox-Dokument und die Journal-Einträge der letzten 7 Tage. Gruppiere sie nach Thema. Schlage pro Gruppe vor, wohin sie gehört, einen Titel für das Zieldokument und eine Zusammenfassung in zwei Sätzen. Schreib noch nichts, zeig mir erst den Plan. Nach meiner Bestätigung legst du die Dokumente an oder hängst an und taggst die Quelleinträge mit \`processed\`.

## Was nicht hierher gehört

- Passwörter, API-Schlüssel und andere Geheimnisse. Die gehören in einen Passwort-Manager.
- Personenbezogene Daten anderer ohne deren Einwilligung.
`;

const PARA_GUIDE = `PARA sortiert danach, **wann du etwas brauchst**, nicht nach Thema.

| Wo | Was dort liegt |
| --- | --- |
| Sammlung \`Projekte\` | Vorhaben mit Ziel und Ende, etwa "Version 2 veröffentlichen" |
| Sammlung \`Bereiche\` | Laufende Verantwortung ohne Ende, etwa "Finanzen" |
| Sammlung \`Ressourcen\` | Themen und Nachschlagewerke für später |
| Archiv | Alles aus den dreien, das erledigt ist oder ruht |

## So nutzt du es hier

- Sammlungen sind flach. Gib jedem Projekt **ein Dokument** in \`Projekte\` und lege seine Notizen als Unterdokumente darunter.
- Es gibt keine Archiv-Sammlung. Orimora hat ein eingebautes Archiv: Archiviere ein fertiges Projekt, dann verschwindet es aus Listen und Standardsuche, bleibt aber wiederherstellbar.
- Verschiebe Dokumente, wenn sich ihre Bedeutung ändert. Eine nützliche Notiz aus einem fertigen Projekt wandert nach \`Ressourcen\`, der Rest wird archiviert.
- Halte Themen über Tags fest, nicht über tiefe Verschachtelung. Tagge eine Notiz mit \`postgres\`, egal wo sie gerade liegt.
`;

export const de: WorkspaceTemplateContent = {
	brain: (selection) => {
		const withPara = selection.has('para');
		const hubs: TemplateDocument[] = [
			hub(
				'Entscheidungen',
				'⚖️',
				'Getroffene Entscheidungen, jeweils mit Frage, Antwort und Begründung.',
				{
					title: 'Entscheidung · Beispielfrage?',
					markdown:
						'**Frage:** Was war offen?\n\n**Entscheidung:** Was wir tun.\n\n**Warum:** Die Begründung, und was wir verworfen haben.',
				}
			),
			hub('Personen', '👥', 'Was ich über die Menschen weiß, mit denen ich arbeite.', {
				title: 'Vorname Nachname',
				markdown: '**Rolle:** …\n\n**Kontext:** …\n\n**Offene Punkte:** …',
			}),
		];
		if (!withPara) {
			hubs.push(
				hub('Projekte', '🚧', 'Eine Seite pro laufendem Projekt.', {
					title: 'Projekt · Beispiel',
					markdown:
						'**Ziel:** …\n\n**Stand:** …\n\n**Nächster Schritt:** …\n\nNotizen zu diesem Projekt liegen als Unterdokumente unter dieser Seite.',
				})
			);
		}
		hubs.push(
			hub('Lektüre', '📚', 'Notizen zu Büchern, Artikeln und Vorträgen.', {
				title: 'Autor: Titel',
				markdown: '**Quelle:** …\n\n**Kernpunkte:**\n\n- \n\n**Was ich mitnehme:** …',
			})
		);
		return [
			{
				name: 'Brain',
				description:
					'Langzeitgedächtnis für meinen KI-Assistenten: README und Hub-Dokumente.',
				icon: '🧠',
				documents: [
					{
						title: 'README',
						emoji: '📌',
						markdown: brainReadme(withPara, selection.has('handbook')),
					},
					...hubs,
				],
			},
			{
				name: 'Inbox',
				description:
					'Schnelle Notizen, geschrieben von quick_capture. Noch nicht verarbeitet.',
				icon: '📥',
				role: 'inbox',
				documents: [],
			},
			{
				name: 'Journal',
				description: 'Ein Dokument pro Tag, geschrieben von journal_append.',
				icon: '📓',
				role: 'journal',
				documents: [],
			},
		];
	},
	para: () => [
		{
			name: 'Projekte',
			description: 'Vorhaben mit Ziel und Ende. Ein Dokument pro Projekt.',
			icon: '🚧',
			documents: [
				{
					title: 'Beispielprojekt',
					emoji: '🚧',
					markdown:
						'**Ziel:** Was ist erledigt, wenn das hier fertig ist?\n\n**Termin:** …\n\n**Nächster Schritt:** …\n\nNotizen zu diesem Projekt liegen unter dieser Seite. Archiviere das Projekt, wenn es fertig ist.',
					children: [
						{ title: 'Notizen', markdown: 'Ein Unterdokument des Beispielprojekts.' },
					],
				},
			],
		},
		{
			name: 'Bereiche',
			description: 'Laufende Verantwortung ohne Enddatum.',
			icon: '🌱',
			documents: [],
		},
		{
			name: 'Ressourcen',
			description: 'Themen und Nachschlagewerke für später.',
			icon: '🗂️',
			documents: [
				{ title: 'So funktioniert diese Ablage (PARA)', emoji: '🧭', markdown: PARA_GUIDE },
			],
		},
	],
	handbook: () => [
		{
			name: 'Handbuch',
			description: 'Wie das Team arbeitet: die Seiten, die alle kennen sollten.',
			icon: '📘',
			documents: [
				{
					title: 'Hier starten',
					emoji: '👋',
					markdown:
						'Willkommen. Diese Seite ist der Einstieg für neue Teammitglieder.\n\n## Wo was liegt\n\n- `Handbuch`: wie wir arbeiten, Rollen, Absprachen\n- `Anleitungen`: Schritt-für-Schritt-Anleitungen\n- `Entscheidungen`: was wir entschieden haben und warum\n- `Meetings`: Notizen, ein Dokument pro Meeting\n\n## Faustregeln\n\n- Ein Thema pro Dokument. Details liegen als Unterdokumente darunter.\n- Der Titel ist ein Hauptwort, damit man ihn nach Thema findet.\n- Veraltete Seiten werden archiviert, nicht gelöscht.',
				},
			],
		},
		{
			name: 'Anleitungen',
			description: 'Schritt-für-Schritt-Anleitungen für wiederkehrende Aufgaben.',
			icon: '🛠️',
			documents: [
				{
					title: 'So schreibst du eine Anleitung',
					markdown:
						'## Ziel\n\nWas kann man, nachdem man dieser Anleitung gefolgt ist?\n\n## Bevor du anfängst\n\n- Was gebraucht wird (Zugänge, Werkzeuge)\n\n## Schritte\n\n1. Erster Schritt\n2. Zweiter Schritt\n\n## Wenn etwas schiefgeht\n\nWen man fragt, wo man nachsieht.',
				},
			],
		},
		{
			name: 'Entscheidungen',
			description: 'Entscheidungen mit Begründung, damit niemand zweimal fragen muss.',
			icon: '⚖️',
			documents: [
				{
					title: 'Entscheidung · Beispielfrage?',
					markdown:
						'**Status:** vorgeschlagen / entschieden / ersetzt\n\n**Frage:** Was war offen?\n\n**Entscheidung:** Was wir tun.\n\n**Warum:** Die Begründung, und was wir verworfen haben.\n\n**Entschieden von:** …\n\n**Datum:** …',
				},
			],
		},
		{
			name: 'Meetings',
			description: 'Meeting-Notizen, ein Dokument pro Meeting.',
			icon: '🗓️',
			documents: [
				{
					title: 'Meeting · JJJJ-MM-TT · Thema',
					markdown:
						'**Teilnehmende:** …\n\n## Agenda\n\n- \n\n## Notizen\n\n- \n\n## Entscheidungen\n\n- \n\n## Aufgaben\n\n- [ ] Wer macht was bis wann',
				},
			],
		},
	],
};
