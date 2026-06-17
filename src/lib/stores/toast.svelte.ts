export type ToastType = 'success' | 'error' | 'warning' | 'info';

export interface Toast {
	id: string;
	type: ToastType;
	message: string;
	duration: number;
}

const items = $state<Toast[]>([]);

function add(type: ToastType, message: string, duration = 3500): string {
	const id = Math.random().toString(36).slice(2, 10);
	items.push({ id, type, message, duration });
	if (duration > 0) {
		setTimeout(() => remove(id), duration);
	}
	return id;
}

function remove(id: string) {
	const idx = items.findIndex((t) => t.id === id);
	if (idx !== -1) items.splice(idx, 1);
}

export const toast = {
	get items(): Toast[] {
		return items;
	},
	/** @param duration ms, 0 = persistent */
	success: (message: string, duration?: number) => add('success', message, duration),
	error: (message: string, duration?: number) => add('error', message, duration ?? 5000),
	warning: (message: string, duration?: number) => add('warning', message, duration),
	info: (message: string, duration?: number) => add('info', message, duration),
	remove,
};
