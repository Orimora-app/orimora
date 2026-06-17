function createLinkUrlDialog() {
	let resolver = $state<((value: string | null) => void) | null>(null);
	let initialHref = $state('');

	return {
		get isOpen() {
			return resolver !== null;
		},
		get initialHref() {
			return initialHref;
		},
		request(initial: string): Promise<string | null> {
			initialHref = initial;
			return new Promise((resolve) => {
				resolver = resolve;
			});
		},
		complete(value: string | null) {
			const fn = resolver;
			if (!fn) return;
			resolver = null;
			fn(value);
		},
	};
}

export const linkUrlDialog = createLinkUrlDialog();
