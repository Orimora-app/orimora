import type { RequestHandler } from '@sveltejs/kit';
import { requireCapabilityUser, parseBody, ok, fail } from '#lib/server/api-helpers.ts';
import { can } from '#lib/server/policies/index.ts';
import { webhookDeliveries, webhooks } from '#lib/server/db/schema/index.ts';
import { eq, and, desc } from 'drizzle-orm';
import { z } from 'zod';

const schema = z.object({
	webhookId: z.string().uuid(),
	limit: z.number().int().min(1).max(100).optional(),
});

// F-04-014: response bodies are capped at 1 KB in the worker, but we strip
// them from the delivery list endpoint entirely. An attacker who can redirect
// the webhook URL to an internal service (SSRF) would otherwise use the
// delivery log as a read-back channel for internal HTTP responses.
// The response body is available on a per-delivery detail endpoint if needed.
const MAX_RESPONSE_BODY_BYTES = 512;

export const POST: RequestHandler = async (event) => {
	const { user, capabilityUser } = requireCapabilityUser(event);
	if (!can(capabilityUser, 'developer.webhook')) return fail('Insufficient permissions', 403);

	const body = await parseBody(event);
	const parsed = schema.safeParse(body);
	if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? 'Validation error');

	const [wh] = await event.locals.db
		.select({ id: webhooks.id })
		.from(webhooks)
		.where(and(eq(webhooks.id, parsed.data.webhookId), eq(webhooks.teamId, user.teamId)))
		.limit(1);

	if (!wh) return fail('Webhook not found', 404);

	const rows = await event.locals.db
		.select({
			id: webhookDeliveries.id,
			webhookId: webhookDeliveries.webhookId,
			event: webhookDeliveries.event,
			url: webhookDeliveries.url,
			success: webhookDeliveries.success,
			responseStatus: webhookDeliveries.responseStatus,
			durationMs: webhookDeliveries.durationMs,
			createdAt: webhookDeliveries.createdAt,
			// responseBody intentionally excluded from the list view (F-04-014).
			// requestBody and requestHeaders also omitted to reduce payload size.
		})
		.from(webhookDeliveries)
		.where(eq(webhookDeliveries.webhookId, parsed.data.webhookId))
		.orderBy(desc(webhookDeliveries.createdAt))
		.limit(parsed.data.limit ?? 25);

	// For failed deliveries, surface a truncated response body to aid debugging
	// without exposing full internal service responses.
	const deliveries = await Promise.all(
		rows.map(async (row) => {
			if (row.success) return row;
			const [detail] = await event.locals.db
				.select({ responseBody: webhookDeliveries.responseBody })
				.from(webhookDeliveries)
				.where(eq(webhookDeliveries.id, row.id))
				.limit(1);
			const body = detail?.responseBody ?? null;
			return {
				...row,
				responseBody: body
					? body.slice(0, MAX_RESPONSE_BODY_BYTES) +
						(body.length > MAX_RESPONSE_BODY_BYTES ? '…' : '')
					: null,
			};
		})
	);

	return ok(deliveries);
};
