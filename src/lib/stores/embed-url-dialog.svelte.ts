function createEmbedUrlDialog() {
	let resolver = $state<((value: string | null) => void) | null>(null);

	return {
		get isOpen() {
			return resolver !== null;
		},
		request(): Promise<string | null> {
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

export const embedUrlDialog = createEmbedUrlDialog();
