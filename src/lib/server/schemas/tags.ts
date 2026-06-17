import { z } from 'zod';

const tagHexColor = z
	.string()
	.regex(/^#[0-9a-fA-F]{6}$/, 'Color must be #RRGGBB')
	.transform((s) => s.toLowerCase());

export const CreateTagSchema = z.object({
	name: z.string().min(1).max(50).trim(),
	color: tagHexColor.optional(),
});

export const UpdateTagSchema = z.object({
	id: z.string().uuid(),
	name: z.string().min(1).max(50).trim().optional(),
	color: z.union([tagHexColor, z.null()]),
});

export const ToggleTagFavoriteSchema = z.object({
	id: z.string().uuid(),
});

export const DeleteTagSchema = z.object({
	id: z.string().uuid(),
});

export const AddDocumentTagSchema = z.object({
	documentId: z.string().uuid(),
	tagId: z.string().uuid(),
});

export const RemoveDocumentTagSchema = z.object({
	documentId: z.string().uuid(),
	tagId: z.string().uuid(),
});
