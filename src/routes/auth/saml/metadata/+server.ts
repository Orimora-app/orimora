import type { RequestHandler } from '@sveltejs/kit';
import { generateSpMetadataXml } from '#lib/server/auth/saml/sp.ts';

/**
 * Public SP metadata endpoint (E2.2). IdP administrators point their tooling
 * here to import our entityID + ACS URL. Public by design (no secrets — only the
 * SP *public* signing cert). Cached for an hour.
 */
export const GET: RequestHandler = async () => {
	const xml = generateSpMetadataXml();
	return new Response(xml, {
		headers: {
			'Content-Type': 'application/samlmetadata+xml; charset=utf-8',
			'Content-Disposition': 'inline; filename="orimora-sp-metadata.xml"',
			'Cache-Control': 'public, max-age=3600',
		},
	});
};
