import * as m from '#lib/paraglide/messages.js';
import { classifyRelativeUpdate } from '#lib/utils/date.ts';

/** Relative "updated …" label for the meta line under the title (moved out of
 *  the merged top bar). */
export function formatUpdatedAt(date: Date | string): string {
	const d = typeof date === 'string' ? new Date(date) : date;
	const rel = classifyRelativeUpdate(Date.now(), d.getTime());
	switch (rel.kind) {
		case 'just_now':
			return m.doc_updated_just_now();
		case 'minutes':
			return m.doc_updated_min_ago({ count: String(rel.count) });
		case 'hours':
			return m.doc_updated_hours_ago({ count: String(rel.count) });
		case 'date':
			return m.doc_updated_date({ date: d.toLocaleDateString() });
	}
}
