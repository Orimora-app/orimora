import { pgTable, uuid, timestamp, customType } from 'drizzle-orm/pg-core';
import { documents } from './documents';

const bytea = customType<{ data: Buffer }>({
	dataType() {
		return 'bytea';
	},
});

/**
 * Stores the Yjs document state for real-time collaboration.
 * One row per document – updated on every debounced persistence cycle.
 */
export const yjsDocuments = pgTable('yjs_documents', {
	documentId: uuid('document_id')
		.primaryKey()
		.references(() => documents.id, { onDelete: 'cascade' }),
	state: bytea('state').notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type YjsDocument = typeof yjsDocuments.$inferSelect;
