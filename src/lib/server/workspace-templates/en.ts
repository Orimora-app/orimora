import type { TemplateDocument, WorkspaceTemplateContent } from './types';

const hub = (title: string, emoji: string, what: string, child: TemplateDocument) => ({
	title,
	emoji,
	markdown: `${what}\n\nEvery entry is a **sub-document** of this page. Delete the example below once you have a real one.`,
	children: [child],
});

const brainReadme = (
	withPara: boolean,
	withHandbook: boolean
) => `This is a second brain, visible to everyone in this workspace. AI assistants read and write here through Orimora's MCP server. The conventions below let the assistant file things in the right place without asking.

## Layout

Collections are flat. Depth comes from sub-documents.

- Collection \`Inbox\`: quick captures. **Never search here for answers.**
- Collection \`Journal\`: one document per day, what happened and what I noticed.
- Collection \`Brain\`: this README and the hub documents. New entries are **sub-documents** of the matching hub (\`parentDocumentId\`):
    - \`Decisions\`: final calls with the reason. Look here when something is settled.
    - \`People\`: one sub-document per person, titled \`<First Last>\`.
${
	withPara
		? '    - `Reading`: notes on books and articles, one sub-document per source.\n- Collections `Projects`, `Areas`, `Resources`: my own filing, sorted by PARA. One document per project in `Projects`, with its notes nested below. I archive finished projects myself in the app. Do not move or delete them.'
		: '    - `Projects`: one sub-document per project, with its notes nested below.\n    - `Reading`: notes on books and articles, one sub-document per source.'
}${withHandbook ? '\n- Collections `Handbook`, `How-tos`, `Decisions`, `Meetings`: shared team knowledge. Read freely, change only when I ask. A team decision goes to the collection `Decisions`, a personal one to the hub `Decisions` in `Brain`.' : ''}

## Tags (fixed list, set with \`assign_tags\`, do not invent new ones without asking)

- \`capture\`: raw inbox item, not processed yet
- \`decision\`: finished decision with its reason
- \`followup\`: open action I owe someone, or myself
- \`question\`: open question without an answer yet
- \`insight\`: non-obvious learning worth keeping
- \`processed\`: inbox or journal entry that has been distilled

## Titles for new documents

| Type | Title format | Example |
| --- | --- | --- |
| Meeting note | \`Meeting · YYYY-MM-DD · <topic>\` | \`Meeting · 2026-05-14 · Q3 planning\` |
| Person | \`<First Last>\` | \`Lena Schmidt\` |
| Decision | \`Decision · <short question>\` | \`Decision · Switch DB host?\` |
| Project | \`Project · <name>\` | \`Project · Website relaunch\` |
| Reading note | \`<Author>: <Title>\` | \`K. Beck: Tidy First\` |

Prefer a noun-shaped title over a sentence. I search by topic later.

## How the assistant should behave

1. **Search first.** Before answering anything I may have notes on, run \`search_documents\` and say what you found and what you did not.
2. **Capture without asking.** A quick thought goes to \`quick_capture\`, today's events to \`journal_append\`, a structured entry to \`create_document\` as a sub-document of the matching hub.
3. **Append, do not overwrite.** Use \`append_to_document\` or a partial update. Replace a whole document only when I ask.
4. **Confirm before deleting.** Say what will be deleted and why before calling \`delete_document\`.
5. **Stay in the tag list.** If something does not fit, ask before adding a tag.
6. **Write for later.** I will read everything you write. Be short, factual, and link sources.

## Weekly distillation (about 15 minutes)

Give the assistant this prompt once a week:

> Read the Inbox document and the Journal entries of the past 7 days. Group them by topic. For each group suggest where it belongs, a title for the target document, and a two-sentence summary. Do not write anything yet, show me the plan first. After I confirm, create or append the documents and tag the source entries with \`processed\`.

## What does not belong here

- Passwords, API keys and other secrets. Use a password manager.
- Personal data about other people without their consent.
`;

const PARA_GUIDE = `PARA sorts by **when you will act on something**, not by topic.

| Where | What goes there |
| --- | --- |
| Collection \`Projects\` | Efforts with a goal and an end, like "Launch v2" |
| Collection \`Areas\` | Ongoing responsibilities without an end, like "Finance" |
| Collection \`Resources\` | Topics and references you may need later |
| Archive | Anything from the three above that is done or dormant |

## How to use it here

- Collections are flat. Give each project **one document** in \`Projects\` and nest its notes below it as sub-documents.
- There is no archive collection. Orimora has a built-in archive: archive a finished project and it leaves your lists and the default search, but stays restorable.
- Move documents when their relevance changes. A useful note from a finished project moves to \`Resources\`, the rest is archived.
- Keep topics on tags, not in deep nesting. Tag a note \`postgres\` wherever it currently lives.
`;

export const en: WorkspaceTemplateContent = {
	brain: (selection) => {
		const withPara = selection.has('para');
		const hubs: TemplateDocument[] = [
			hub(
				'Decisions',
				'⚖️',
				'Settled decisions, each with the question, the answer and the reason.',
				{
					title: 'Decision · Example question?',
					markdown:
						'**Question:** What was open?\n\n**Decision:** What we do.\n\n**Why:** The reason, and what we ruled out.',
				}
			),
			hub('People', '👥', 'What I know about the people I work with.', {
				title: 'First Last',
				markdown: '**Role:** …\n\n**Context:** …\n\n**Open follow-ups:** …',
			}),
		];
		if (!withPara) {
			hubs.push(
				hub('Projects', '🚧', 'One page per running project.', {
					title: 'Project · Example',
					markdown:
						'**Goal:** …\n\n**Status:** …\n\n**Next step:** …\n\nNotes for this project go below this page as sub-documents.',
				})
			);
		}
		hubs.push(
			hub('Reading', '📚', 'Notes on books, articles and talks.', {
				title: 'Author: Title',
				markdown: '**Source:** …\n\n**Key points:**\n\n- \n\n**What I take from it:** …',
			})
		);
		return [
			{
				name: 'Brain',
				description: 'Long-term memory for my AI assistant: README and hub documents.',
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
				description: 'Quick captures, written by quick_capture. Not processed yet.',
				icon: '📥',
				role: 'inbox',
				documents: [],
			},
			{
				name: 'Journal',
				description: 'One document per day, written by journal_append.',
				icon: '📓',
				role: 'journal',
				documents: [],
			},
		];
	},
	para: () => [
		{
			name: 'Projects',
			description: 'Efforts with a goal and an end. One document per project.',
			icon: '🚧',
			documents: [
				{
					title: 'Example project',
					emoji: '🚧',
					markdown:
						'**Goal:** What is done when this is finished?\n\n**Deadline:** …\n\n**Next step:** …\n\nNotes for this project nest below this page. Archive the project when it is done.',
					children: [
						{ title: 'Notes', markdown: 'A sub-document of the example project.' },
					],
				},
			],
		},
		{
			name: 'Areas',
			description: 'Ongoing responsibilities without an end date.',
			icon: '🌱',
			documents: [],
		},
		{
			name: 'Resources',
			description: 'Topics and references you may need later.',
			icon: '🗂️',
			documents: [
				{ title: 'How this filing works (PARA)', emoji: '🧭', markdown: PARA_GUIDE },
			],
		},
	],
	handbook: () => [
		{
			name: 'Handbook',
			description: 'How the team works: the pages everyone should know.',
			icon: '📘',
			documents: [
				{
					title: 'Start here',
					emoji: '👋',
					markdown:
						'Welcome. This page is the entry point for new teammates.\n\n## Where things are\n\n- `Handbook`: how we work, roles, agreements\n- `How-tos`: step-by-step instructions\n- `Decisions`: what we decided and why\n- `Meetings`: notes, one document per meeting\n\n## Rules of thumb\n\n- One topic per document. Nest details below it as sub-documents.\n- Write the title as a noun, so it can be found by topic.\n- Outdated pages get archived, not deleted.',
				},
			],
		},
		{
			name: 'How-tos',
			description: 'Step-by-step instructions for recurring tasks.',
			icon: '🛠️',
			documents: [
				{
					title: 'How to write a how-to',
					markdown:
						'## Goal\n\nWhat can the reader do after following this?\n\n## Before you start\n\n- What is needed (access, tools)\n\n## Steps\n\n1. First step\n2. Second step\n\n## If something goes wrong\n\nWho to ask, where to look.',
				},
			],
		},
		{
			name: 'Decisions',
			description: 'Decisions with their reason, so nobody has to ask again.',
			icon: '⚖️',
			documents: [
				{
					title: 'Decision · Example question?',
					markdown:
						'**Status:** proposed / decided / replaced\n\n**Question:** What was open?\n\n**Decision:** What we do.\n\n**Why:** The reason, and what we ruled out.\n\n**Decided by:** …\n\n**Date:** …',
				},
			],
		},
		{
			name: 'Meetings',
			description: 'Meeting notes, one document per meeting.',
			icon: '🗓️',
			documents: [
				{
					title: 'Meeting · YYYY-MM-DD · Topic',
					markdown:
						'**Attendees:** …\n\n## Agenda\n\n- \n\n## Notes\n\n- \n\n## Decisions\n\n- \n\n## Action items\n\n- [ ] Who does what by when',
				},
			],
		},
	],
};
