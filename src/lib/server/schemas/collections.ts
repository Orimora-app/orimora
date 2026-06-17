import { z } from 'zod';

const tagNamesSchema = z.array(z.string().min(1).max(50).trim()).max(20).optional();

export const CreateCollectionSchema = z.object({
	name: z.string().min(1).max(100).trim(),
	description: z.string().max(500).trim().optional(),
	icon: z.string().max(10).optional(),
	color: z
		.string()
		.regex(/^#[0-9a-fA-F]{6}$/)
		.optional(),
	tags: tagNamesSchema,
});

export const UpdateCollectionSchema = z.object({
	id: z.string().uuid(),
	name: z.string().min(1).max(100).trim().optional(),
	description: z.string().max(500).trim().optional().nullable(),
	icon: z.string().max(10).optional().nullable(),
	color: z
		.string()
		.regex(/^#[0-9a-fA-F]{6}$/)
		.optional()
		.nullable(),
	tags: tagNamesSchema,
});
