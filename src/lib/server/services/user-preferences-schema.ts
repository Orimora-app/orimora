/**
 * Whitelist of the preference keys a user may set on their own account.
 * Split from `users.ts` to keep that file within the size budget; `users.ts`
 * re-exports the schema, so importers are unaffected.
 */
import { z } from 'zod';
import { FONT_PRESETS } from '#lib/types/typography.ts';
import { PALETTES } from '#lib/types/theme-palette.ts';

const TYPE_SCALES = [1.125, 1.2, 1.25, 1.333, 1.414] as const;

/**
 * Strict whitelist of user-editable preference keys. Exported so route
 * handlers can validate at the API edge (Defense-in-Depth) and surface
 * clean 400-validation errors instead of the generic 422 the service
 * returns when the merge is rejected. Adding a key here is the SINGLE
 * source-of-truth for "users may set this" — the service layer reuses
 * the same schema, so the two cannot drift.
 */
export const preferencesPatchSchema = z
	.object({
		theme: z.enum(['light', 'dark', 'system']).optional(),
		/** Colour palette / tint axis (orthogonal to light/dark). Derived from the
		 * canonical PALETTES list so this whitelist can never drift from the UI. */
		palette: z.enum(PALETTES as unknown as [string, ...string[]]).optional(),
		/** Custom palette anchors (#rrggbb); shades are derived from these in CSS. */
		customBg: z
			.string()
			.regex(/^#[0-9a-fA-F]{6}$/)
			.optional(),
		customText: z
			.string()
			.regex(/^#[0-9a-fA-F]{6}$/)
			.optional(),
		/** TipTap Focus extension: outline on the active block in the document editor */
		editorBlockFocusHighlight: z.boolean().optional(),
		/**
		 * Where to render the NestedDocuments block on a document page.
		 *  - 'top'    → grid above the editor (Overview-style)
		 *  - 'bottom' → list below the editor (footer-style)
		 * Default behaviour is decided in `getNestedDocsPosition`.
		 */
		nestedDocsPosition: z.enum(['top', 'bottom']).optional(),
		/** Open the last viewed document instead of the home page when the app starts. */
		resumeLastDocument: z.boolean().optional(),
		/** "Senden an": suppress the per-send confirmation modal once opted out. */
		sendToSkipConfirm: z.boolean().optional(),
		/**
		 * One-time welcome overlay on /home for freshly invited members. Set to
		 * `true` by the invite-accept flow, cleared by the client on dismiss.
		 */
		showWelcome: z.boolean().optional(),
		/** Home page setup list: `true` once the user hid it. */
		gettingStartedDismissed: z.boolean().optional(),
		/** `true` once the user picked a starter structure or chose to start empty. */
		structureChosen: z.boolean().optional(),
		/**
		 * Set when the user signed in with a link an operator issued from the
		 * server; the home page shows a notice until the user dismisses it.
		 */
		operatorLoginNotice: z.boolean().optional(),
		/**
		 * Set when an admin removed this account's second factor; the home page
		 * shows a notice until the user dismisses it.
		 */
		mfaAdminResetNotice: z.boolean().optional(),
		/** Same, for a reset from the server shell (`scripts/reset-mfa.mjs`). */
		mfaOperatorResetNotice: z.boolean().optional(),
		/** Set when a sign-in left two or fewer backup codes; cleared by new codes. */
		backupCodesLowNotice: z.boolean().optional(),
		/** `true` once the user dismissed the hint to add a passkey. */
		passkeyHintDismissed: z.boolean().optional(),
		/** `true` once the user finished or skipped the product tour. */
		tourSeen: z.boolean().optional(),
		/**
		 * Document side-panel: which tab is open on load (null = closed). Only
		 * honoured on desktop; narrow viewports open the panel as a transient drawer.
		 */
		docPanelTab: z
			.enum(['toc', 'history', 'backlinks', 'comments', 'ai'])
			.nullable()
			.optional(),
		/* ── Typography preferences ── */
		fontPreset: z.enum(FONT_PRESETS as unknown as [string, ...string[]]).optional(),
		fontSize: z.number().min(14).max(20).optional(),
		lineHeight: z.number().min(1.3).max(1.8).optional(),
		measure: z.number().min(50).max(85).optional(),
		letterSpacing: z.number().min(-0.02).max(0.05).optional(),
		typeScale: z
			.number()
			.refine((v) => (TYPE_SCALES as readonly number[]).includes(v))
			.optional(),
	})
	.strict();
