/** Preset hex colors for tag chips (solid, distinguishable in light and dark UIs). */
export const TAG_COLOR_PRESETS = [
	'#ef4444',
	'#f97316',
	'#ca8a04',
	'#16a34a',
	'#0d9488',
	'#2563eb',
	'#7c3aed',
	'#db2777',
] as const;

export type TagColorPreset = (typeof TAG_COLOR_PRESETS)[number];
