import { z } from 'zod';

export const CreateTemplateSchema = z.object({
	name: z.string().min(1).max(200),
	title: z.string().max(255).optional(),
	emoji: z.string().max(32).optional().nullable(),
	content: z.record(z.string(), z.unknown()).optional(),
	defaultCollectionId: z.string().uuid().optional().nullable(),
});

export const UpdateTemplateSchema = z
	.object({
		id: z.string().uuid(),
		name: z.string().min(1).max(200).optional(),
		title: z.string().max(255).optional(),
		emoji: z.string().max(32).optional().nullable(),
		content: z.record(z.string(), z.unknown()).optional(),
		defaultCollectionId: z.string().uuid().optional().nullable(),
	})
	.refine(
		(d) =>
			d.name !== undefined ||
			d.title !== undefined ||
			d.emoji !== undefined ||
			d.content !== undefined ||
			d.defaultCollectionId !== undefined,
		{ message: 'At least one field to update is required' }
	);

export const TemplateIdSchema = z.object({
	id: z.string().uuid(),
});
