/**
 * Starter structures a workspace can be set up with (see
 * `services/workspace-templates.ts`). A template is plain data: collections,
 * and inside them documents with optional sub-documents. Collections are flat
 * in Orimora, so all depth is expressed through sub-documents.
 */
export const WORKSPACE_TEMPLATE_IDS = ['brain', 'para', 'handbook'] as const;

export type WorkspaceTemplateId = (typeof WORKSPACE_TEMPLATE_IDS)[number];

export const WORKSPACE_TEMPLATE_LOCALES = ['en', 'de'] as const;

export type WorkspaceTemplateLocale = (typeof WORKSPACE_TEMPLATE_LOCALES)[number];

export interface TemplateDocument {
	title: string;
	emoji?: string;
	markdown: string;
	children?: TemplateDocument[];
}

export interface TemplateCollection {
	name: string;
	description: string;
	icon?: string;
	/**
	 * Marks the collection the MCP tools `quick_capture` / `journal_append`
	 * write to. Pinned for the team when no pin is set yet.
	 */
	role?: 'inbox' | 'journal';
	documents: TemplateDocument[];
}

/** Which templates are applied together; lets one template refer to another. */
export type TemplateSelection = ReadonlySet<WorkspaceTemplateId>;

/** One locale's content: every template as a function of the full selection. */
export type WorkspaceTemplateContent = Record<
	WorkspaceTemplateId,
	(selection: TemplateSelection) => TemplateCollection[]
>;
